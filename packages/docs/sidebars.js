import typedocSidebarDicomImageLoader from './docs/api/typedoc-sidebar-dicom-image-loader.cjs';
import typedocSidebarCore from './docs/api/typedoc-sidebar-core.cjs';
import typedocSidebarTools from './docs/api/typedoc-sidebar-tools.cjs';
import typedocSidebarNiftiVolumeLoader from './docs/api/typedoc-sidebar-nifti-volume-loader.cjs';
import typedocSidebarAdapters from './docs/api/typedoc-sidebar-adapters.cjs';

module.exports = {
  typedocSidebar2: [
    {
      type: 'category',
      label: 'Core API',
      link: {
        type: 'doc',
        id: 'api/core/index',
      },
      items: typedocSidebarCore,
    },
  ],
  typedocSidebar22: [
    {
      type: 'category',
      label: 'Tools API',
      link: {
        type: 'doc',
        id: 'api/tools/index',
      },
      items: typedocSidebarTools,
    },
  ],
  typedocSidebar: [
    {
      type: 'category',
      label: 'DICOM Image Loader API',
      link: {
        type: 'doc',
        id: 'api/dicomImageLoader/index',
      },
      items: typedocSidebarDicomImageLoader,
    },
  ],

  typedocSidebar3: [
    {
      type: 'category',
      label: 'NIFTI Volume Loader API',
      link: {
        type: 'doc',
        id: 'api/nifti-volume-loader/index',
      },
      items: typedocSidebarNiftiVolumeLoader,
    },
  ],
  typedocSidebar4: [
    {
      type: 'category',
      label: 'Adapters API',
      link: {
        type: 'doc',
        id: 'api/adapters/index',
      },
      items: typedocSidebarAdapters,
    },
  ],
  docs: [
    {
      type: 'category',
      label: 'Getting Started',
      link: {
        type: 'generated-index',
        title: 'Getting Started',
        description:
          'In this section you will find the basics of using Cornerstone',
      },
      items: [
        'getting-started/overview',
        'getting-started/scope',
        'getting-started/related-libraries',
        'getting-started/installation',
        'getting-started/vue-angular-react-etc',
      ],
    },
    {
      type: 'category',
      label: 'Tutorials',
      collapsed: true,
      link: {
        type: 'generated-index',
        title: 'Tutorials',
        description: 'In this section you will find a collection of tutorials',
      },
      items: [
        'tutorials/intro',
        'tutorials/load-images',
        'tutorials/render-a-series',
        'tutorials/basic-video',
        'tutorials/basic-manipulation-tool',
        'tutorials/basic-annotation-tool',
        'tutorials/basic-segmentation-tools',
        'tutorials/pet-ct-fusion',
        'tutorials/volume-3d-and-surface',
        'tutorials/examples',
      ],
    },
    {
      type: 'category',
      label: 'How-to Guides',
      collapsed: true,
      link: {
        type: 'generated-index',
        title: 'How-to Guides',
        description:
          'In this section you will find how-to guides for cornerstone3D',
      },
      items: [
        'how-to-guides/open-and-close-a-viewer',
        'how-to-guides/save-and-load-a-segmentation',
        'how-to-guides/save-and-load-contours',
        'how-to-guides/save-and-load-measurements',
        'how-to-guides/configuration',
        'how-to-guides/custom-tools',
        'how-to-guides/custom-image-loader',
        'how-to-guides/custom-metadata-provider',
        'how-to-guides/custom-volume-loading',
      ],
    },
    {
      type: 'category',
      label: 'Concepts',
      collapsed: true,
      link: {
        type: 'generated-index',
        title: 'Concepts',
        description:
          'In this section we explain technical concepts that are used in cornerstone3D',
      },
      items: [
        'concepts',
        {
          type: 'category',
          label: 'Core',
          link: { type: 'doc', id: 'concepts/cornerstone-core/index' },
          collapsed: true,
          items: [
            'concepts/cornerstone-core/imageId',
            'concepts/cornerstone-core/imageLoader',
            'concepts/cornerstone-core/images',
            'concepts/cornerstone-core/metadataProvider',
            'concepts/cornerstone-core/volumes',
            'concepts/cornerstone-core/voxelManager',
            'concepts/cornerstone-core/compositeVoxelManager',
            'concepts/cornerstone-core/volumeRenderStrategy',
            'concepts/cornerstone-core/volumeRenderSequences',
            'concepts/cornerstone-core/volumeLoader',
            'concepts/streaming-image-volume/streaming',
            'concepts/streaming-image-volume/re-order',
            'concepts/cornerstone-core/geometryLoader',
            'concepts/cornerstone-core/cache',
            'concepts/cornerstone-core/viewports',
            {
              type: 'category',
              label: 'Viewport Architecture',
              collapsed: true,
              link: {
                type: 'doc',
                id: 'concepts/cornerstone-core/generic-viewport/index',
              },
              items: [
                'concepts/cornerstone-core/generic-viewport/api',
                'concepts/cornerstone-core/generic-viewport/render-paths',
                'concepts/cornerstone-core/generic-viewport/render-backends',
                'concepts/cornerstone-core/generic-viewport/data-bindings-and-loading',
                'concepts/cornerstone-core/generic-viewport/camera',
                'concepts/cornerstone-core/generic-viewport/viewport-projection',
                'concepts/cornerstone-core/generic-viewport/migration',
              ],
            },
            'concepts/cornerstone-core/viewportReferencePresentation',
            'concepts/cornerstone-core/renderingEngine',
            'concepts/cornerstone-core/requestPoolManager',
            'concepts/cornerstone-core/webWorker',
            'concepts/cornerstone-core/settings',
          ],
        },
        {
          type: 'category',
          label: 'Metadata',
          link: { type: 'doc', id: 'concepts/cornerstone-metadata/index' },
          collapsed: true,
          items: [
            'concepts/cornerstone-metadata/index',
            'concepts/cornerstone-metadata/display-sets',
          ],
        },
        // Deliberately outside Metadata: the vocabulary is not about metadata,
        // and display-set splitting is only its first consumer.
        'concepts/safe-functions',
        {
          type: 'category',
          label: 'Progressive Loading',
          collapsed: true,
          link: { type: 'doc', id: 'concepts/progressive-loading/index' },
          items: [
            {
              type: 'category',
              label: 'Server Requirements',
              collapsed: true,
              link: {
                type: 'doc',
                id: 'concepts/progressive-loading/requirements',
              },
              items: ['concepts/progressive-loading/encoding'],
            },
            {
              type: 'category',
              label: 'Retrieve Configuration',
              collapsed: true,
              link: {
                type: 'doc',
                id: 'concepts/progressive-loading/retrieve-configuration',
              },
              items: ['concepts/progressive-loading/advance-retrieve-config'],
            },
            'concepts/progressive-loading/usage',
            {
              type: 'category',
              label: 'Examples',
              collapsed: true,
              link: {
                type: 'doc',
                id: 'concepts/progressive-loading/stackProgressive',
              },
              items: [
                'concepts/progressive-loading/stackProgressive',
                'concepts/progressive-loading/volumeProgressive',
              ],
            },
            'concepts/progressive-loading/non-htj2k-progressive',
          ],
        },
        {
          type: 'category',
          label: 'Tools',
          collapsed: true,
          link: { type: 'doc', id: 'concepts/cornerstone-tools/index' },
          items: [
            'concepts/cornerstone-tools/tools',
            'concepts/cornerstone-tools/toolGroups',
            'concepts/cornerstone-tools/synchronizers',
            'concepts/cornerstone-tools/state-management',
            'concepts/cornerstone-tools/touchEvents',
            {
              type: 'category',
              label: 'Annotations',
              collapsed: true,
              link: {
                type: 'doc',
                id: 'concepts/cornerstone-tools/annotation/index',
              },
              items: [
                'concepts/cornerstone-tools/annotation/state',
                'concepts/cornerstone-tools/annotation/annotationManager',
                'concepts/cornerstone-tools/annotation/selection',
                'concepts/cornerstone-tools/annotation/visibility',
                'concepts/cornerstone-tools/annotation/locking',
                'concepts/cornerstone-tools/annotation/config',
                'concepts/cornerstone-tools/annotation/measurementTargets',
                'concepts/cornerstone-tools/annotation/voxel-statistics',
                'concepts/cornerstone-tools/annotation/annotationGroups',
              ],
            },
            {
              type: 'category',
              label: 'Segmentations',
              collapsed: true,
              link: {
                type: 'doc',
                id: 'concepts/cornerstone-tools/segmentation/index',
              },
              items: [
                'concepts/cornerstone-tools/segmentation/state',
                'concepts/cornerstone-tools/segmentation/active-segmentation',
                'concepts/cornerstone-tools/segmentation/locking',
                'concepts/cornerstone-tools/segmentation/config',
                'concepts/cornerstone-tools/segmentation/segment-index',
                'concepts/cornerstone-tools/segmentation/segmentation-tools',
                'concepts/cornerstone-tools/segmentation/planar-fill-iteration',
                'concepts/cornerstone-tools/segmentation/cursor-strategies',
                'concepts/cornerstone-tools/segmentation/segmentation-contour',
                'concepts/cornerstone-tools/segmentation/saving',
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'category',
      label: 'Contributing',
      link: {
        type: 'generated-index',
        title: 'Contributing',
        description: 'How to contribute to cornerstone3D',
      },
      collapsed: true,
      items: [
        'contribute/pull-request',
        'contribute/documentation',
        'contribute/playwright-tests',
        'contribute/karma-tests',
        'contribute/linking',
      ],
    },
    {
      type: 'category',
      label: 'Specifications',
      link: {
        type: 'generated-index',
        title: 'Specifications',
        description:
          'What the user expects from cornerstone3D, written per feature',
      },
      collapsed: true,
      items: [{ type: 'autogenerated', dirName: 'specs' }],
    },
    {
      type: 'category',
      label: 'Migration Guides',
      link: {
        type: 'generated-index',
        title: 'Migration Guides',
        description:
          'Guides to help you migrate to the latest version of cornerstone3D',
      },
      collapsed: true,
      items: [
        {
          type: 'category',
          label: '5.x → 6.0',
          collapsed: false,
          link: {
            type: 'doc',
            id: 'migration-guides/6x/index',
          },
          items: [
            {
              type: 'category',
              label: 'For humans',
              link: { type: 'doc', id: 'migration-guides/6x/for-humans/index' },
              items: [
                'migration-guides/6x/for-humans/display-sets',
                'migration-guides/6x/for-humans/planar-viewport',
                'migration-guides/6x/for-humans/dimension-groups',
                'migration-guides/6x/for-humans/loading-and-memory',
                'migration-guides/6x/for-humans/view-state',
                'migration-guides/6x/for-humans/scope',
                'migration-guides/6x/for-humans/annotations-and-segmentations',
                'migration-guides/6x/for-humans/edit-segments',
                'migration-guides/6x/for-humans/undo-and-previews',
                'migration-guides/6x/for-humans/measurements',
                'migration-guides/6x/for-humans/smooth-edges',
                'migration-guides/6x/for-humans/contours-and-geometry',
                'migration-guides/6x/for-humans/polyseg',
                'migration-guides/6x/for-humans/video-slides-and-cine',
                'migration-guides/6x/for-humans/check-after-upgrade',
              ],
            },
            {
              type: 'category',
              label: 'For agents',
              link: { type: 'doc', id: 'migration-guides/6x/for-agents/index' },
              items: [
                'migration-guides/6x/for-agents/upgrade-step-by-step',
                'migration-guides/6x/for-agents/api-map',
                'migration-guides/6x/for-agents/next-viewports-only',
                'migration-guides/6x/for-agents/rendering-changes',
                'migration-guides/6x/for-agents/viewport-display',
                'migration-guides/6x/for-agents/two-viewport-example',
                'migration-guides/6x/for-agents/display-migration',
              ],
            },
          ],
        },
        {
          type: 'category',
          label: '4.x -> 5.x',
          collapsed: false,
          link: {
            type: 'doc',
            id: 'migration-guides/5x/index',
          },
          items: [{ type: 'autogenerated', dirName: 'migration-guides/5x' }],
        },
        {
          type: 'category',
          label: '3.x -> 4.x',
          collapsed: false,
          link: {
            type: 'doc',
            id: 'migration-guides/4x/index',
          },
          items: [{ type: 'autogenerated', dirName: 'migration-guides/4x' }],
        },
        {
          type: 'category',
          label: '2.x -> 3.x',
          collapsed: false,
          link: {
            type: 'doc',
            id: 'migration-guides/3x/polyseg',
          },
          items: [{ type: 'autogenerated', dirName: 'migration-guides/3x' }],
        },
        {
          type: 'category',
          label: '1.x -> 2.x',
          collapsed: false,
          link: {
            type: 'doc',
            id: 'migration-guides/2x/general',
          },
          items: [{ type: 'autogenerated', dirName: 'migration-guides/2x' }],
        },
        'migration-guides/legacy-to-3d',
      ],
    },
    'faq',
    'help',
    'examples',
    'test-coverage',
  ],
};
