import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';

/** Query-string tags: "a,b" or repeated → string[]. */
export const toTags = Transform(({ value }) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value));

/** Stored form: trimmed, lowercase, unique. */
export const normTags = (tags: string[]) => [...new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean))];

/** Employees carrying ALL of the given tags (more tags = narrower). */
export const tagsWhere = (tags?: string[]): Prisma.EmployeeWhereInput => (tags?.length ? { tags: { hasEvery: normTags(tags) } } : {});
