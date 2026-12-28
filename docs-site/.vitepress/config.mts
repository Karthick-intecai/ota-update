import { defineConfig } from 'vitepress';

// Pages include the guides that live next to the code (cli/, sdk/, server/, dashboard/), so the
// docs site never drifts from them. Their links point at repo files, which the site doesn't serve.
export default defineConfig({
  title: 'OTA Platform',
  description: 'Over-the-air updates for Expo and React Native apps',
  cleanUrls: true,
  ignoreDeadLinks: true,
  themeConfig: {
    sidebar: [
      { text: 'Getting started', link: '/' },
      { text: 'CLI', link: '/cli' },
      { text: 'Expo apps', link: '/expo' },
      { text: 'React Native apps', link: '/react-native' },
      { text: 'Dashboard', link: '/dashboard' },
    ],
  },
});
