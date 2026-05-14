<?php
/**
 * Server-side render + payload building for the block.
 *
 * Render strategy:
 *  - Block attributes carry an array of post snapshots (used only by the
 *    editor preview). At render time we re-fetch each post by ID and render
 *    inline using WordPress's native embed template functions:
 *      - the_post_thumbnail()
 *      - the_excerpt_embed()       (filterable by plugins/themes)
 *      - do_action('embed_content_meta')  (lets WooCommerce inject product
 *        price + buy buttons; the standard slot used by embed-content.php)
 *      - the_embed_site_title()    (handles WP logo fallback automatically)
 *      - print_embed_sharing_button() / print_embed_sharing_dialog()
 *
 *    The win: markup matches core's embed-content.php byte-for-byte, and any
 *    plugin that hooks the standard embed actions/filters works for free.
 *
 *  - We loop $GLOBALS['post'] per card via setup_postdata() and restore the
 *    original post afterwards.
 *
 *  - No transient cache at render time: object cache covers get_post() /
 *    thumbnail meta lookups, and any page-level cache covers the rest.
 *
 * @package collect-local-oembed
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Renders the block server-side and builds the canonical post payload for the
 * editor picker.
 */
class CLOE_Render {

	/**
	 * Render callback for the block.
	 *
	 * @param array $attributes Block attributes.
	 *
	 * @return string
	 */
	public static function render( $attributes ) {
		$snapshots = isset( $attributes['posts'] ) && is_array( $attributes['posts'] )
			? $attributes['posts']
			: array();

		if ( empty( $snapshots ) ) {
			return '';
		}

		// Resolve IDs from the editor snapshot into live publish-status posts.
		$post_objects = array();
		foreach ( $snapshots as $snapshot ) {
			if ( empty( $snapshot['id'] ) ) {
				continue;
			}
			$post = get_post( (int) $snapshot['id'] );
			if ( $post && 'publish' === $post->post_status ) {
				$post_objects[] = $post;
			}
		}

		if ( empty( $post_objects ) ) {
			return '';
		}

		// Share button uses dashicons; not auto-loaded on the front-end.
		wp_enqueue_style( 'dashicons' );

		$wrapper_attrs = get_block_wrapper_attributes(
			array( 'class' => 'cloe-list' )
		);

		// Stash + restore $GLOBALS['post'] so we don't leak our per-card setup
		// into the rest of the page (e.g. comments, related posts widgets).
		$original_post = isset( $GLOBALS['post'] ) ? $GLOBALS['post'] : null;

		// Cache the priorities of core's embed_content_meta hooks once. We
		// remove + re-add print_embed_comments_button per-iteration on
		// product cards. has_action() returns the priority int or false.
		$comments_action_priority = has_action( 'embed_content_meta', 'print_embed_comments_button' );
		$share_action_priority    = has_action( 'embed_content_meta', 'print_embed_sharing_button' );

		ob_start();
		?>
		<ul <?php echo $wrapper_attrs; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>>
			<?php
			foreach ( $post_objects as $post ) :
				$GLOBALS['post'] = $post; // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited
				setup_postdata( $post );

				// Detect WC products. WC_Embed gates all its product-embed
				// hooks on is_embedded_product() (which requires is_embed()
				// to be true) — that never fires for inline block render,
				// so we replicate the price + buy buttons + comment-hide
				// behaviour ourselves for product posts.
				$is_product = ( 'product' === get_post_type( $post ) );
				$wc_product = ( $is_product && function_exists( 'wc_get_product' ) )
					? wc_get_product( $post->ID )
					: null;

				// On product cards the comments link is noise — WC's own
				// product embed strips it via remove_comments_button (which
				// is gated on is_embedded_product() and never fires for us).
				// Unhook print_embed_comments_button for this iteration; we
				// restore it after rendering the card to preserve order.
				$suppress_comments = $is_product && false !== $comments_action_priority;
				if ( $suppress_comments ) {
					remove_action(
						'embed_content_meta',
						'print_embed_comments_button',
						$comments_action_priority
					);
				}
				?>
				<?php
				// Replicate the thumbnail shape logic from core's
				// embed-content.php: loop all registered sizes to find the
				// widest aspect ratio, then classify as 'rectangular' (>=1.75)
				// or 'square' (anything else). Rectangular shows ABOVE the
				// heading at full width; square shows AFTER the heading and
				// floats left of the excerpt.
				$thumbnail_id = 0;
				$shape        = '';
				$image_size   = 'full';

				if ( has_post_thumbnail() ) {
					$thumbnail_id = get_post_thumbnail_id();
				}
				if ( 'attachment' === get_post_type() && function_exists( 'wp_attachment_is_image' ) && wp_attachment_is_image() ) {
					$thumbnail_id = get_the_ID();
				}

				/** This filter is documented in wp-includes/theme-compat/embed-content.php */
				$thumbnail_id = apply_filters( 'embed_thumbnail_id', $thumbnail_id );

				if ( $thumbnail_id ) {
					$aspect_ratio = 1;
					$measurements = array( 1, 1 );

					$meta = wp_get_attachment_metadata( $thumbnail_id );
					if ( ! empty( $meta['sizes'] ) ) {
						foreach ( $meta['sizes'] as $size_name => $size_data ) {
							if (
								! empty( $size_data['height'] )
								&& ( $size_data['width'] / $size_data['height'] ) > $aspect_ratio
							) {
								$aspect_ratio = $size_data['width'] / $size_data['height'];
								$measurements = array( $size_data['width'], $size_data['height'] );
								$image_size   = $size_name;
							}
						}
					}

					// This filter is documented in wp-includes/theme-compat/embed-content.php.
					$image_size = apply_filters( 'embed_thumbnail_image_size', $image_size, $thumbnail_id );

					$shape = ( $measurements[0] / $measurements[1] ) >= 1.75 ? 'rectangular' : 'square';

					// This filter is documented in wp-includes/theme-compat/embed-content.php.
					$shape = apply_filters( 'embed_thumbnail_image_shape', $shape, $thumbnail_id );
				}
				?>
				<li <?php post_class( array( 'cloe-card', 'wp-embed' ) ); ?>>
					<?php if ( $thumbnail_id && 'rectangular' === $shape ) : ?>
						<div class="wp-embed-featured-image rectangular">
							<a href="<?php the_permalink(); ?>" target="_top">
								<?php echo wp_get_attachment_image( $thumbnail_id, $image_size ); ?>
							</a>
						</div>
					<?php endif; ?>

					<p class="wp-embed-heading">
						<a href="<?php the_permalink(); ?>" target="_top">
							<?php the_title(); ?>
						</a>
					</p>

					<?php if ( $thumbnail_id && 'square' === $shape ) : ?>
						<div class="wp-embed-featured-image square">
							<a href="<?php the_permalink(); ?>" target="_top">
								<?php echo wp_get_attachment_image( $thumbnail_id, $image_size ); ?>
							</a>
						</div>
					<?php endif; ?>

					<?php if ( $wc_product ) : ?>
						<p>
							<span class="wc-embed-price">
								<?php echo $wc_product->get_price_html(); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
							</span>
						</p>
					<?php endif; ?>

					<div class="wp-embed-excerpt">
						<?php the_excerpt_embed(); ?>
					</div>

					<?php
					if ( $wc_product && class_exists( 'WC_Embed' ) ) {
						// product_buttons() is public static with no gate, so
						// we can call it directly to get WC's exact markup.
						echo WC_Embed::product_buttons(); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
					}

					/**
					 * Fires between the embed excerpt and the footer.
					 *
					 * Standard core slot — other plugins may hook here.
					 */
					do_action( 'embed_content' );
					?>

					<div class="wp-embed-footer">
						<?php the_embed_site_title(); ?>

						<div class="wp-embed-meta">
							<?php
							/**
							 * Fires inside the embed meta area.
							 *
							 * Core hooks print_embed_comments_button +
							 * print_embed_sharing_button here. The comments
							 * button is suppressed per-iteration above for
							 * product cards via remove_action, then restored
							 * after the card markup closes so the comments /
							 * share visual order is preserved on the next
							 * iteration.
							 */
							do_action( 'embed_content_meta' );
							?>
						</div>
					</div>

					<?php
					// Core's template places this after the .wp-embed div via
					// the embed_footer action. We can't put it outside the
					// <li> without breaking HTML, so it lives inside the card
					// and CSS positions it absolutely over the card surface.
					print_embed_sharing_dialog();
					?>
				</li>
				<?php
				if ( $suppress_comments ) {
					// Re-add print_embed_comments_button. If it shares its
					// priority bucket with print_embed_sharing_button, naively
					// re-adding pushes it to the END of that bucket, which
					// reverses the visual order to [share, comments]. To keep
					// the original [comments, share] order, also remove +
					// re-add the share button so both go back in sequence.
					$share_in_same_bucket = false !== $share_action_priority
						&& $share_action_priority === $comments_action_priority;

					if ( $share_in_same_bucket ) {
						remove_action(
							'embed_content_meta',
							'print_embed_sharing_button',
							$share_action_priority
						);
					}
					add_action(
						'embed_content_meta',
						'print_embed_comments_button',
						$comments_action_priority
					);
					if ( $share_in_same_bucket ) {
						add_action(
							'embed_content_meta',
							'print_embed_sharing_button',
							$share_action_priority
						);
					}
				}
			endforeach;
			?>
		</ul>
		<?php

		// Restore global post state.
		$GLOBALS['post'] = $original_post; // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited
		if ( $original_post instanceof WP_Post ) {
			setup_postdata( $original_post );
		} else {
			wp_reset_postdata();
		}

		return (string) ob_get_clean();
	}

	/**
	 * Build the canonical payload for a post.
	 *
	 * IMPORTANT — this is the rendering contract for the editor preview.
	 * The keys returned here are consumed directly by src/edit.js (search
	 * results list, selected list, preview cards). Adding fields is safe;
	 * renaming or removing them will break the editor preview silently
	 * until the JS is updated to match.
	 *
	 * Currently consumed by:
	 *   - REST search endpoint (returns array of payloads to the picker)
	 *   - Block attributes (the editor stores each picked post's payload
	 *     verbatim in `attributes.posts`)
	 *
	 * NOT used by the front-end render anymore — that path goes through
	 * native WP embed template functions against $GLOBALS['post']. We only
	 * read `id` from the stored snapshot on render and re-fetch live.
	 *
	 * @param WP_Post $post Post object.
	 *
	 * @return array
	 */
	public static function build_post_payload( $post ) {
		$post = get_post( $post );
		if ( ! $post ) {
			return array();
		}

		$thumbnail_id = get_post_thumbnail_id( $post );
		$thumbnail    = '';
		$thumb_w      = 0;
		$thumb_h      = 0;
		if ( $thumbnail_id ) {
			$img = wp_get_attachment_image_src( $thumbnail_id, 'medium' );
			if ( $img ) {
				$thumbnail = $img[0];
				$thumb_w   = (int) $img[1];
				$thumb_h   = (int) $img[2];
			}
		}

		$excerpt = has_excerpt( $post )
			? wp_strip_all_tags( get_the_excerpt( $post ) )
			: wp_trim_words( wp_strip_all_tags( strip_shortcodes( $post->post_content ) ), 30, '…' );

		return array(
			'id'               => (int) $post->ID,
			'post_type'        => $post->post_type,
			'title'            => html_entity_decode( get_the_title( $post ), ENT_QUOTES, 'UTF-8' ),
			'permalink'        => get_permalink( $post ),
			'excerpt'          => $excerpt,
			'thumbnail'        => $thumbnail,
			'thumbnail_width'  => $thumb_w,
			'thumbnail_height' => $thumb_h,
			'author'           => get_the_author_meta( 'display_name', $post->post_author ),
			'date_formatted'   => get_the_date( '', $post ),
		);
	}
}
