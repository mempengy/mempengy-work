/** The formats the office feature owns. The core knows formats only as strings. */
export type OfficeFormat = 'xlsx' | 'pptx';

export const isOfficeFormat = (format: unknown): format is OfficeFormat => format === 'xlsx' || format === 'pptx';
