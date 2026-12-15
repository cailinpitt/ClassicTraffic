// 511 sites list one camera per location, with each of its views in `images`.

/**
 * The working views at a location. The first keeps the location's id, so recent
 * post history still applies; the others are marked as extra views.
 * @param {{id: number|string, images?: object[]}} site
 * @returns {{id: number|string, img: object, extraView: boolean}[]}
 */
function cameraViews(site) {
  return (site.images || [])
    .map((img, index) => ({ img, id: index === 0 ? site.id : `${site.id}-${img.id}`, extraView: index > 0 }))
    .filter(({ img }) => img.imageUrl && !img.disabled && !img.blocked);
}

module.exports = { cameraViews };
