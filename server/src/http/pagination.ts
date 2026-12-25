import * as z from 'zod';

/**
 * Cursor pagination (Global Constraints): `?limit=` is 50 by default and at most 200; `?cursor=` is
 * the `nextCursor` of the previous page, the ID of its last item.
 */
export const pageQuery = z.object({
  limit: z
    .string()
    .regex(/^\d+$/, 'Must be a whole number')
    .transform(Number)
    .pipe(z.number().int().min(1, 'Must be at least 1').max(200, 'Must be at most 200'))
    .optional(),
  cursor: z.uuid('Not a cursor from this list').optional(),
});

export const DEFAULT_PAGE_SIZE = 50;
