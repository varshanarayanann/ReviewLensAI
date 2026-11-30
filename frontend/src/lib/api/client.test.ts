import { expect, it, vi } from 'vitest'
import { downloadTargetExport } from './client'

it.each([
  null,
  "attachment; filename*=UTF-8''%zz-reviews.csv",
  'attachment; filename="../other-reviews.csv"',
  'attachment; filename="report.md"',
])('uses a CSV fallback when the response has no usable filename (%s)', async (header) => {
  const headers = new Headers()
  if (header) headers.set('Content-Disposition', header)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('id,rating,review_text,review_date', { headers })))
  const file = await downloadTargetExport('https://api.test', 'target-a', 'test-token', 'csv', new AbortController().signal)
  expect(file.filename).toBe('reviews-target-a.csv')
  expect(await file.blob.text()).toBe('id,rating,review_text,review_date')
})
