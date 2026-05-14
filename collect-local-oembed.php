<?php
/**
 * Plugin Name:       Collect Local oEmbed
 * Description:       A Gutenberg block that collects local posts and renders them as native-style WordPress embed cards.
 * Requires at least: 6.2
 * Requires PHP:      7.4
 * Version:           0.1.0
 * Author:            Glynn Quelch
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       collect-local-oembed
 *
 * @package collect-local-oembed
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'CLOE_PLUGIN_FILE', __FILE__ );
define( 'CLOE_PLUGIN_DIR', plugin_dir_path( __FILE__ ) );
define( 'CLOE_PLUGIN_URL', plugin_dir_url( __FILE__ ) );
define( 'CLOE_BLOCK_NAME', 'collect-local-oembed/posts' );

require_once CLOE_PLUGIN_DIR . 'includes/class-cloe-render.php';
require_once CLOE_PLUGIN_DIR . 'includes/class-cloe-rest.php';

/**
 * Register the block from the wp-scripts build directory.
 *
 * @return void
 */
function cloe_register_block() {
	$build_metadata = CLOE_PLUGIN_DIR . 'build/block.json';

	if ( ! file_exists( $build_metadata ) ) {
		return;
	}

	register_block_type(
		$build_metadata,
		array(
			'render_callback' => array( 'CLOE_Render', 'render' ),
		)
	);
}
add_action( 'init', 'cloe_register_block' );
