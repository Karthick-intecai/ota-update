/**
 * Runs before every dashboard test file. `findBy…` and `waitFor` wait up to 5 s instead of 1 s:
 * under `pnpm test` the server suite runs alongside, and a page's first fetch can take longer.
 */
import { configure } from '@testing-library/react';

configure({ asyncUtilTimeout: 5000 });
