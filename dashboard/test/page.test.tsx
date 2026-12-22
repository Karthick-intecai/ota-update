import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import Page from '../app/page';

test('home page shows the OTA Platform heading and Phase 0 notice', () => {
  render(<Page />);
  expect(screen.getByRole('heading', { level: 1, name: 'OTA Platform' })).toBeDefined();
  expect(screen.getByText('Phase 0 — nothing here yet')).toBeDefined();
});
