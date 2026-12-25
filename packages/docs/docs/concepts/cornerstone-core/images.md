---
id: images
title: Image Object
summary: Core data structure representing medical images in Cornerstone, containing pixel data, metadata, and methods for image manipulation and rendering
---

# Image Object

An [image loader](./imageLoader.md) returns an image load object: the `promise` of the image, and
optionally a `cancelFn` that stops the request. The promise gives an image object.

These are the main fields of an image object. You can read about each one in the [IImage section](/docs/api/core/namespaces/Types/interfaces/IImage) of API reference.

```js
interface IImage {
  imageId: string
  sharedCacheKey?: string
  minPixelValue: number
  maxPixelValue: number
  slope: number
  intercept: number
  windowCenter: number[]
  windowWidth: number[]
  getPixelData: () => Array<number>
  getCanvas: () => HTMLCanvasElement
  rows: number
  columns: number
  height: number
  width: number
  color: boolean
  rgba: boolean
  numberOfComponents: number
  columnPixelSpacing: number
  rowPixelSpacing: number
  sliceThickness?: number
  invert: boolean
  sizeInBytes: number
  scaling?: {
    PET?: {
      SUVlbmFactor?: number
      SUVbsaFactor?: number
      suvbwToSuvlbm?: number
      suvbwToSuvbsa?: number
    }
  }
}
```
