// "Search by image": hands the picture's address to a visual search site.

export const IMAGE_SEARCH_ENGINES = Object.freeze([["lens", "Google Lens"], ["bing", "Bing Visual Search"]]);

export const validImageSearchEngine = value => IMAGE_SEARCH_ENGINES.some(([id]) => id === value);

export const imageSearchName = engine => IMAGE_SEARCH_ENGINES.find(([id]) => id === engine)?.[1] ?? IMAGE_SEARCH_ENGINES[0][1];

// The address that opens the search for an http(s) image, or null.
export function imageSearchUrl(engine, imageUrl) {
  let image;
  try { image = new URL(String(imageUrl)); } catch { return null; }
  if (!/^https?:$/u.test(image.protocol)) return null;
  const encoded = encodeURIComponent(image.href);
  return engine === "bing"
    ? `https://www.bing.com/images/search?view=detailv2&iss=sbi&q=imgurl:${encoded}`
    : `https://lens.google.com/uploadbyurl?url=${encoded}`;
}
