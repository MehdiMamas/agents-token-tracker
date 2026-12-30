// Category labels, read from the uploader's own categories.json so both sides agree (v4 categoryLabel).
import cats from "../../plugin/categories.json";

const LABELS = cats.labels as Record<string, string>;
export const categoryLabel = (slug: string): string => LABELS[slug] ?? slug;
