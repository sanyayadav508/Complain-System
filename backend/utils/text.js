/**
 * Small, dependency-free text similarity used by duplicate complaint
 * detection. Token overlap (Jaccard) plus a title/description blend is enough
 * to catch "garbage piling near the school gate" vs "school gate garbage pile"
 * without shipping a model to the API server.
 */

const STOP_WORDS = new Set([
  "the", "a", "an", "is", "are", "was", "were", "at", "in", "on", "near", "of",
  "and", "or", "to", "for", "from", "with", "this", "that", "there", "here",
  "it", "its", "please", "kindly", "very", "too", "also", "has", "have", "had",
  "been", "be", "by", "as", "we", "our", "my", "me", "i",
]);

export const tokenize = (value) =>
  String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097F\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));

export const jaccard = (left, right) => {
  const a = new Set(tokenize(left));
  const b = new Set(tokenize(right));

  if (!a.size || !b.size) return 0;

  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;

  return shared / (a.size + b.size - shared);
};

/** Blend the title and description similarity into a 0..1 score. */
export const textSimilarity = ({ titleA, titleB, bodyA, bodyB } = {}) => {
  const title = jaccard(titleA, titleB);
  const body = jaccard(bodyA, bodyB);

  if (!body && !title) return 0;

  return Math.round((title * 0.4 + body * 0.6) * 100) / 100;
};

export default { tokenize, jaccard, textSimilarity };
