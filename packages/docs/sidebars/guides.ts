import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

// Top-level categories render as eyebrow labels (custom.css, .theme-doc-sidebar-item-category-level-1).
// Only pages that exist are listed; the Workflows, Operating and Extending groups from the design
// handoff join once their articles are written.
const sidebars: SidebarsConfig = {
  guides: [
    {
      type: 'category',
      label: 'Start here',
      collapsible: false,
      items: [
        'introduction',
        'getting-started',
        'your-first-onboarding',
        'announcing-a-new-customer',
        'collecting-new-consents',
        'sending-customer-data',
        'verifying-notifications',
        'resending-notifications',
        'reading-an-onboarding',
        'configuration',
        'extending',
      ],
    },
  ],
};

export default sidebars;
