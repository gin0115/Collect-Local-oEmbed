// Local empty postcss config so cosmiconfig stops here and does not
// walk up to wp-content/postcss.config.js (which requires packages
// not installed in this plugin). wp-scripts handles autoprefixer
// internally, so no plugins are needed for our SCSS/CSS pipeline.
module.exports = {};
