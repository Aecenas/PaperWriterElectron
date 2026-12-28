// The catalog uses the English data only for search terms and fallback
// labels. Chinese entries supply display order, glyphs and tone variants.
export function emojiDatasetPlugin() {
  return {
    name: "paperwriter-emoji-datasets",
    enforce: "pre",
    apply: "build",
    transform(source, id) {
      const locale = /\/emojibase-data\/(zh|en)\/compact\.json$/.exec(id.replaceAll("\\", "/"))?.[1];
      if (!locale) return null;
      const entries = JSON.parse(source);
      const data = locale === "en"
        ? entries.map(({ hexcode, label, tags }) => ({ hexcode, label, tags }))
        : entries.map(({ group, hexcode, label, order, skins, tags, unicode }) => ({
          group, hexcode, label, order, tags, unicode,
          skins: skins?.map(({ hexcode, label, unicode }) => ({ hexcode, label, unicode })),
        }));
      return { code: JSON.stringify(data), map: null };
    },
  };
}
