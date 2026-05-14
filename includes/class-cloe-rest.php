<?php
/**
 * Custom REST endpoint that powers the editor's filterable post picker.
 *
 * @package collect-local-oembed
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * REST routes for the block editor picker.
 */
class CLOE_REST {

	const NAMESPACE = 'collect-local-oembed/v1';

	/**
	 * Wire up the rest_api_init hook.
	 *
	 * @return void
	 */
	public static function register() {
		add_action( 'rest_api_init', array( __CLASS__, 'register_routes' ) );
	}

	/**
	 * Register the search route.
	 *
	 * @return void
	 */
	public static function register_routes() {
		register_rest_route(
			self::NAMESPACE,
			'/search',
			array(
				'methods'             => WP_REST_Server::READABLE,
				'callback'            => array( __CLASS__, 'search' ),
				'permission_callback' => array( __CLASS__, 'permission' ),
				'args'                => array(
					'search'      => array(
						'type'              => 'string',
						'default'           => '',
						'sanitize_callback' => 'sanitize_text_field',
					),
					'post_type'   => array(
						'type'    => 'array',
						'default' => array( 'post' ),
						'items'   => array( 'type' => 'string' ),
					),
					'tax_filters' => array(
						'type'              => 'string',
						'default'           => '',
						'sanitize_callback' => 'wp_unslash',
					),
					'per_page'    => array(
						'type'    => 'integer',
						'default' => 20,
						'minimum' => 1,
						'maximum' => 50,
					),
					'page'        => array(
						'type'    => 'integer',
						'default' => 1,
						'minimum' => 1,
					),
					'context'     => array(
						'type'    => 'string',
						'default' => 'view',
						'enum'    => array( 'view', 'picker' ),
					),
					'include'     => array(
						'type'    => 'array',
						'default' => array(),
						'items'   => array( 'type' => 'integer' ),
					),
				),
			)
		);
	}

	/**
	 * Permission callback. Requires an authenticated user with edit_posts.
	 *
	 * WP REST automatically validates the X-WP-Nonce header on
	 * cookie-authenticated requests, so a logged-in user without a valid
	 * nonce is downgraded to anonymous and current_user_can returns false.
	 * We still verify the nonce explicitly here as defence in depth: if a
	 * future change to WP REST loosens that check, we don't accidentally
	 * expose a logged-in user's posts to other-origin requests.
	 *
	 * @param WP_REST_Request $request Request object.
	 *
	 * @return boolean|WP_Error
	 */
	public static function permission( WP_REST_Request $request ) {
		if ( ! current_user_can( 'edit_posts' ) ) {
			return new WP_Error(
				'rest_forbidden',
				__( 'Sorry, you are not allowed to use this endpoint.', 'collect-local-oembed' ),
				array( 'status' => rest_authorization_required_code() )
			);
		}

		$nonce = $request->get_header( 'x-wp-nonce' );
		if ( ! $nonce || ! wp_verify_nonce( $nonce, 'wp_rest' ) ) {
			return new WP_Error(
				'rest_cookie_invalid_nonce',
				__( 'Cookie nonce is invalid.', 'collect-local-oembed' ),
				array( 'status' => 403 )
			);
		}

		return true;
	}

	/**
	 * Search handler.
	 *
	 * Returns an array of post payloads. The shape of each item depends on
	 * the `context` param:
	 *   - `picker` — minimal fields shown in the editor results list
	 *     (id, post_type, title, date_formatted, permalink). Avoids the
	 *     thumbnail/excerpt lookups that aren't shown until a post is
	 *     actually selected.
	 *   - `view` (default) — full payload from CLOE_Render::build_post_payload,
	 *     which is what we want when the editor stores a selection.
	 *
	 * Also sends standard pagination headers on the response so the editor
	 * can drive a "Load more" UI:
	 *   - X-WP-Total      — total matching rows
	 *   - X-WP-TotalPages — total page count at the requested per_page
	 *
	 * @param WP_REST_Request $request Request object.
	 *
	 * @return WP_REST_Response
	 */
	public static function search( WP_REST_Request $request ) {
		$search      = (string) $request->get_param( 'search' );
		$post_types  = (array) $request->get_param( 'post_type' );
		$per_page    = (int) $request->get_param( 'per_page' );
		$page        = (int) $request->get_param( 'page' );
		$context     = (string) $request->get_param( 'context' );
		$include     = array_filter( array_map( 'intval', (array) $request->get_param( 'include' ) ) );
		$tax_filters = json_decode( (string) $request->get_param( 'tax_filters' ), true );

		// Restrict to viewable, accessible post types.
		$allowed_types = array();
		foreach ( $post_types as $slug ) {
			$slug   = sanitize_key( $slug );
			$pt_obj = get_post_type_object( $slug );
			if ( $pt_obj && ! empty( $pt_obj->public ) ) {
				$allowed_types[] = $slug;
			}
		}

		if ( empty( $allowed_types ) ) {
			$allowed_types = array( 'post' );
		}

		$args = array(
			'post_type'           => $allowed_types,
			'post_status'         => 'publish',
			'posts_per_page'      => $per_page,
			'paged'               => $page,
			'ignore_sticky_posts' => true,
			'orderby'             => 'date',
			'order'               => 'DESC',
		);

		if ( '' !== $search ) {
			$args['s'] = $search;
		}

		// `include` is the editor's "fetch one post's full payload" path —
		// no pagination, no search.
		if ( ! empty( $include ) ) {
			$args['post__in']       = $include;
			$args['orderby']        = 'post__in';
			$args['posts_per_page'] = count( $include );
			$args['paged']          = 1;
			unset( $args['s'] );
		}

		if ( is_array( $tax_filters ) && ! empty( $tax_filters ) ) {
			$tax_query = array( 'relation' => 'AND' );

			foreach ( $tax_filters as $tax_slug => $term_ids ) {
				$tax_slug = sanitize_key( $tax_slug );
				$term_ids = array_filter( array_map( 'intval', (array) $term_ids ) );
				if ( ! taxonomy_exists( $tax_slug ) || empty( $term_ids ) ) {
					continue;
				}
				$tax_query[] = array(
					'taxonomy' => $tax_slug,
					'field'    => 'term_id',
					'terms'    => $term_ids,
				);
			}

			if ( count( $tax_query ) > 1 ) {
				$args['tax_query'] = $tax_query;
			}
		}

		$query = new WP_Query( $args );
		$out   = array();

		foreach ( $query->posts as $post ) {
			$out[] = 'picker' === $context
				? self::build_picker_payload( $post )
				: CLOE_Render::build_post_payload( $post );
		}

		$response    = rest_ensure_response( $out );
		$total       = (int) $query->found_posts;
		$total_pages = $per_page > 0 ? (int) ceil( $total / $per_page ) : 0;

		$response->header( 'X-WP-Total', (string) $total );
		$response->header( 'X-WP-TotalPages', (string) $total_pages );

		return $response;
	}

	/**
	 * Minimal payload for the picker results list.
	 *
	 * Skip the thumbnail + excerpt work that the picker UI doesn't show.
	 * When a result is actually selected, the editor re-fetches the full
	 * payload via context=view and stores that on the block.
	 *
	 * @param WP_Post $post Post object.
	 *
	 * @return array
	 */
	protected static function build_picker_payload( $post ) {
		return array(
			'id'             => (int) $post->ID,
			'post_type'      => $post->post_type,
			'title'          => html_entity_decode( get_the_title( $post ), ENT_QUOTES, 'UTF-8' ),
			'permalink'      => get_permalink( $post ),
			'date_formatted' => get_the_date( '', $post ),
		);
	}
}

CLOE_REST::register();
