"""Prepare an aligned CT slab and labelmap from public IDC v25 DICOM.
CT: NLST Research Team, 2013, https://doi.org/10.7937/TCIA.HMQ8-J677
SEG: Thiriveedhi et al., 2024, https://doi.org/10.5281/zenodo.8347011
CC BY 4.0 https://creativecommons.org/licenses/by/4.0/
IDC: Fedorov et al., 2023, https://doi.org/10.1148/rg.230180
Modifications: 65 central slices, HU conversion, SEG geometry correction,
five lung lobes grouped by side. No identifiers in the output.
"""

from pathlib import Path
import concurrent.futures as futures
import hashlib
import sys
import subprocess
import xml.etree.ElementTree as et
import pydicom as d
import numpy as np

work, dest = map(Path, sys.argv[1:3])
for folder in [work, dest]:
    folder.mkdir(parents=True, exist_ok=True)
root = "https://idc-open-data.s3.amazonaws.com/"


def download(arg):
    url, path, size = arg
    if not path.exists() or (size and path.stat().st_size != size):
        subprocess.run(
            [
                "curl",
                "-fsS",
                "--max-time",
                "95",
                "--retry",
                "2",
                root + url,
                "-o",
                str(path),
            ],
            check=True,
        )
    if size:
        assert size == path.stat().st_size


jobs = []
for prefix, uid in [
    ("ct", "9e7dc056-400c-4ac1-b01c-8e8441486f3c"),
    ("seg", "3a84b4b8-b9c1-45e5-99db-d778fd5218f8"),
]:
    manifest = work / (prefix + ".xml")
    download(("?list-type=2&prefix=" + uid + "/", manifest, None))
    entries = et.parse(manifest).findall("{*}Contents")
    assert len(entries) == (162 if prefix == "ct" else 1)
    for i, row in enumerate(entries):
        key = row.findtext("{*}Key")
        assert key.startswith(uid + "/") and key.endswith(".dcm")
        jobs.append((key, work / f"{prefix}{i}.dcm", int(row.findtext("{*}Size"))))
with futures.ThreadPoolExecutor(8) as pool:
    list(pool.map(download, jobs))
ct = sorted(
    [d.dcmread(p) for p in work.glob("ct*.dcm")],
    key=lambda c: float(c.ImagePositionPatient[2]),
)
s = d.dcmread(work / "seg0.dcm")
ref = s.SharedFunctionalGroupsSequence[0]
assert list(ref.PlaneOrientationSequence[0].ImageOrientationPatient) == [
    1,
    0,
    0,
    0,
    -1,
    0,
]
assert s.Rows == s.Columns == 512 and s.SegmentationType == "BINARY"
assert s.ReferencedSeriesSequence[0].SeriesInstanceUID == ct[0].SeriesInstanceUID
assert [s.SegmentSequence[i - 1].SegmentNumber for i in range(11, 16)] == list(
    range(11, 16)
)
assert np.allclose(ref.PixelMeasuresSequence[0].PixelSpacing, [0.742188] * 2)
ct = ct[49:114]
assert np.allclose(
    np.diff([float(c.ImagePositionPatient[2]) for c in ct]), 2, atol=0.02
)
for c in ct:
    assert c.FrameOfReferenceUID == s.FrameOfReferenceUID and list(
        c.ImageOrientationPatient
    ) == [1, 0, 0, 0, 1, 0]
    assert (
        np.allclose(c.PixelSpacing, [0.742188] * 2)
        and c.RescaleSlope == 1
        and c.RescaleIntercept == -1024
    )
    assert c.Rows == c.Columns == 512
pixels = np.stack([c.pixel_array.astype("<i2") - 1024 for c in ct])
labels = np.zeros(pixels.shape, dtype="u1")
ids = {c.SOPInstanceUID: i for i, c in enumerate(ct)}
for i, f in enumerate(s.PerFrameFunctionalGroupsSequence):
    n = int(f.SegmentIdentificationSequence[0].ReferencedSegmentNumber)
    if n not in range(11, 16):
        continue
    k = ids.get(
        f.DerivationImageSequence[0].SourceImageSequence[0].ReferencedSOPInstanceUID
    )
    if k is None:
        continue
    pos = np.array(f.PlanePositionSequence[0].ImagePositionPatient, dtype=float)
    pos[1] -= 511 * 0.742188
    assert np.allclose(pos, ct[k].ImagePositionPatient, atol=0.002)
    packed = np.frombuffer(s.PixelData, dtype="u1", count=32768, offset=i * 32768)
    mask = np.unpackbits(packed, bitorder="little").reshape(512, 512)[::-1].astype(bool)
    assert not labels[k][mask].any()
    labels[k][mask] = 1 if n < 13 else 2
assert all(np.count_nonzero(labels[k]) > 20000 for k in range(len(ct)))
for n in [1, 2]:
    region = pixels[labels == n]
    print("lung", n, region.size, "voxels, median HU", np.median(region))
    assert np.median(region) < -400
for name, data in [("ct.bin", pixels), ("mask.bin", labels)]:
    digest = hashlib.sha256(data.tobytes()).hexdigest()
    if (
        digest
        != {
            "ct.bin": "8d6d542a8a8485ed1705bd0691a518904f96f53c8c1b0cb175d7b1f0a364301f",
            "mask.bin": "3cc663ba86e51562fc4a762347aa8ffcbdb80a71732c921dc4c7d9fe7beb1a00",
        }[name]
    ):
        raise ValueError(f"Unexpected {name} hash {digest}")
    print(name, digest)
    data.tofile(dest / name)
