/**
 * Block entry point — wp-scripts compiles this to build/index.js, which
 * is enqueued as the block's editorScript via block.json.
 *
 * Registers the block on the client, importing block.json metadata,
 * the Edit component, and the SCSS bundles. The block is rendered
 * server-side by CLOE_Render::render() in PHP, so `save` returns null
 * (no static markup is persisted).
 *
 * @package collect-local-oembed
 */

import { registerBlockType } from '@wordpress/blocks';
import { __ } from '@wordpress/i18n';

import metadata from './block.json';
import Edit from './edit';
import './style.scss';
import './editor.scss';

registerBlockType( metadata.name, {
	...metadata,
	title: __( 'Collect Local oEmbed', 'collect-local-oembed' ),
	edit: Edit,
	save: () => null,
} );
