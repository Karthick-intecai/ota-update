/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

jest.mock('@ota/react-native', () => ({
  getCurrentUpdate: () => ({ id: null, isEmbedded: true }),
  reportRendered: jest.fn(),
  installCrashHandler: jest.fn(),
}));

test('renders the built-in bundle label and reports the render', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<App />);
  });
  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain('embedded');
  expect(require('@ota/react-native').reportRendered).toHaveBeenCalled();
});
