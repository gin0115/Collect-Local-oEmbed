/**
 * Block editor for the Collect Local oEmbed block.
 *
 * Provides:
 *   - The Edit component (block edit/preview surface)
 *   - InspectorControls for selection summary + card sizing
 *   - An in-canvas picker (EditorPanel) with search, post-type/taxonomy
 *     filters, paginated results, and the selected list
 *   - The editor preview card (EditorCard) — mirrors the frontend
 *     wp-embed markup so the same style.scss rules apply
 *
 * Talks to the REST endpoint at /collect-local-oembed/v1/search; full
 * payloads stored on `attributes.posts` are the contract built by
 * CLOE_Render::build_post_payload in PHP.
 *
 * @package collect-local-oembed
 */

import { __, sprintf } from '@wordpress/i18n';
import { useState, useEffect, useMemo, useRef } from '@wordpress/element';
import {
	useBlockProps,
	InspectorControls,
	BlockControls,
} from '@wordpress/block-editor';
import { useSelect } from '@wordpress/data';
import {
	PanelBody,
	TextControl,
	CheckboxControl,
	FormTokenField,
	Button,
	Spinner,
	Placeholder,
	Notice,
	ToolbarGroup,
	ToolbarButton,
	RangeControl,
} from '@wordpress/components';
import apiFetch from '@wordpress/api-fetch';
import { addQueryArgs } from '@wordpress/url';
import {
	edit as editIcon,
	seen as previewIcon,
	chevronUp,
	chevronDown,
	trash,
} from '@wordpress/icons';

const REST_NAMESPACE = '/collect-local-oembed/v1';

// Picker page size. Capped at 50 in the REST endpoint
// (CLOE_REST::register_routes per_page args).
const PICKER_PER_PAGE = 50;

/**
 * Click handler that swallows navigation. Used on links + buttons inside
 * the editor preview so the user can edit the block without accidentally
 * following the card's permalink or opening the (un-wired) share dialog.
 *
 * @param {Event} e Click event.
 */
const preventNav = ( e ) => e.preventDefault();

/**
 * Resolve a post title for display, falling back when the REST response
 * returns an empty string (drafts / auto-drafts with no title set).
 *
 * @param {string} title Raw title from the REST payload.
 * @return {string} Displayable title, never empty.
 */
const displayTitle = ( title ) =>
	title && title.trim()
		? title
		: __( '(no title)', 'collect-local-oembed' );

/**
 * Block edit component.
 *
 * Renders either the in-canvas picker (when `editMode` is on, or there
 * are no posts yet) or a preview of the selected cards. The same
 * `attributes.posts` payload is consumed by the PHP frontend render via
 * CLOE_Render::build_post_payload.
 *
 * @param {Object}   props
 * @param {Object}   props.attributes
 * @param {Function} props.setAttributes
 */
export default function Edit( { attributes, setAttributes } ) {
	const { posts = [], maxWidth = 500, cardGap = 24 } = attributes;
	const blockProps = useBlockProps( {
		className: 'cloe-block-editor',
		// CSS variable consumed by .wp-embed's margin-bottom in style.scss.
		style: { '--cloe-card-gap': `${ cardGap }px` },
	} );

	const cardStyle =
		maxWidth > 0 ? { maxWidth: `${ maxWidth }px` } : undefined;

	// Default to edit-mode when the block is fresh so the user lands on the picker.
	const [ editMode, setEditMode ] = useState( () => posts.length === 0 );

	// __unstableBase is the public WP REST /wp/v2/ index — no auth required.
	const { siteName, siteIconUrl } = useSelect( ( select ) => {
		const site = select( 'core' ).getEntityRecord(
			'root',
			'__unstableBase'
		);
		return {
			siteName: site?.name || __( 'Site', 'collect-local-oembed' ),
			siteIconUrl:
				site?.site_icon_url ||
				'/wp-includes/images/w-logo-blue.png',
		};
	}, [] );

	const [ postTypes, setPostTypes ] = useState( [] );
	const [ selectedTypes, setSelectedTypes ] = useState( [ 'post' ] );
	// All taxonomies the user can see, loaded once. We filter client-side
	// against the selected post types instead of re-hitting REST on every
	// type toggle.
	const [ allTaxonomies, setAllTaxonomies ] = useState( [] );
	const [ termFilters, setTermFilters ] = useState( {} );
	const [ search, setSearch ] = useState( '' );
	const [ results, setResults ] = useState( [] );
	const [ loadingResults, setLoadingResults ] = useState( false );
	const [ loadingMore, setLoadingMore ] = useState( false );
	const [ error, setError ] = useState( '' );
	// Pagination for the picker. `page` is the page we'll fetch NEXT on
	// loadMore; hasMore is set from the REST X-WP-TotalPages header.
	const [ page, setPage ] = useState( 1 );
	const [ hasMore, setHasMore ] = useState( false );

	const searchTimer = useRef( null );

	// Filter the cached taxonomy list client-side by the INTERSECTION of
	// the selected post types' own `taxonomies` arrays. A taxonomy is only
	// useful as a filter if every selected type actually has it — anything
	// else would silently exclude posts of the type(s) that don't share it.
	const taxonomies = useMemo( () => {
		if ( ! selectedTypes.length || ! allTaxonomies.length ) {
			return [];
		}
		const selectedTypeObjects = postTypes.filter( ( t ) =>
			selectedTypes.includes( t.slug )
		);
		if ( ! selectedTypeObjects.length ) {
			return [];
		}
		const sharedSlugs = selectedTypeObjects.reduce(
			( acc, type ) =>
				acc === null
					? new Set( type.taxonomies )
					: new Set(
							type.taxonomies.filter( ( s ) => acc.has( s ) )
					  ),
			null
		);
		return allTaxonomies.filter( ( tax ) => sharedSlugs.has( tax.slug ) );
	}, [ allTaxonomies, postTypes, selectedTypes ] );

	const showTaxFilters = taxonomies.length > 0;

	// Drop any active term filter whose taxonomy is no longer in the
	// visible (intersected) list, so a hidden value can't silently
	// constrain the search.
	useEffect( () => {
		const visibleSlugs = new Set( taxonomies.map( ( t ) => t.slug ) );
		setTermFilters( ( prev ) => {
			let changed = false;
			const next = { ...prev };
			Object.keys( next ).forEach( ( s ) => {
				if ( ! visibleSlugs.has( s ) ) {
					delete next[ s ];
					changed = true;
				}
			} );
			return changed ? next : prev;
		} );
	}, [ taxonomies ] );

	useEffect( () => {
		// Load post types and the full taxonomy list in parallel, once.
		apiFetch( { path: '/wp/v2/types?context=edit' } )
			.then( ( data ) => {
				const list = Object.values( data || {} )
					.filter( ( t ) => t.viewable && t.rest_base )
					.map( ( t ) => ( {
						slug: t.slug,
						name: t.name,
						rest_base: t.rest_base,
						taxonomies: t.taxonomies || [],
					} ) );
				setPostTypes( list );
			} )
			.catch( () => setPostTypes( [] ) );

		apiFetch( { path: '/wp/v2/taxonomies?context=edit' } )
			.then( ( data ) => {
				const list = Object.values( data || {} )
					.filter(
						( t ) =>
							t.visibility && t.visibility.show_ui !== false
					)
					.map( ( t ) => ( {
						slug: t.slug,
						name: t.name,
						rest_base: t.rest_base,
					} ) );
				setAllTaxonomies( list );
			} )
			.catch( () => setAllTaxonomies( [] ) );
	}, [] );

	useEffect( () => {
		if ( searchTimer.current ) {
			clearTimeout( searchTimer.current );
		}
		searchTimer.current = setTimeout( () => {
			runSearch();
		}, 250 );
		return () => {
			if ( searchTimer.current ) {
				clearTimeout( searchTimer.current );
			}
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [ search, selectedTypes, termFilters ] );

	/**
	 * Fetch a page of results from the picker endpoint.
	 *
	 * `targetPage === 1` replaces the current results list (used on
	 * initial search / filter change); any higher value appends to the
	 * existing list (used by the Load more button).
	 *
	 * Reads the X-WP-TotalPages response header to update `hasMore` so
	 * the Load more button can decide whether to render.
	 *
	 * @param {number} targetPage 1-based page index to fetch.
	 * @return {Promise<void>}
	 */
	const fetchPickerPage = ( targetPage ) => {
		const isFirstPage = targetPage === 1;
		if ( isFirstPage ) {
			setLoadingResults( true );
		} else {
			setLoadingMore( true );
		}
		setError( '' );

		return apiFetch( {
			path: addQueryArgs( `${ REST_NAMESPACE }/search`, {
				search,
				post_type: selectedTypes,
				tax_filters: JSON.stringify( termFilters ),
				per_page: PICKER_PER_PAGE,
				page: targetPage,
				context: 'picker',
			} ),
			// Need the raw response so we can read X-WP-TotalPages.
			parse: false,
		} )
			.then( ( response ) => {
				const totalPages = parseInt(
					response.headers.get( 'X-WP-TotalPages' ) || '0',
					10
				);
				setHasMore( targetPage < totalPages );
				setPage( targetPage );
				return response.json();
			} )
			.then( ( data ) => {
				const next = Array.isArray( data ) ? data : [];
				setResults( ( prev ) =>
					isFirstPage ? next : [ ...prev, ...next ]
				);
			} )
			.catch( ( err ) => {
				setError(
					err.message ||
						__( 'Search failed.', 'collect-local-oembed' )
				);
				if ( isFirstPage ) {
					setResults( [] );
				}
				setHasMore( false );
			} )
			.finally( () => {
				setLoadingResults( false );
				setLoadingMore( false );
			} );
	};

	const runSearch = () => fetchPickerPage( 1 );

	const loadMore = () => fetchPickerPage( page + 1 );

	const togglePostType = ( slug, checked ) => {
		setSelectedTypes( ( prev ) =>
			checked ? [ ...new Set( [ ...prev, slug ] ) ] : prev.filter( ( s ) => s !== slug )
		);
	};

	const setTermsForTax = ( taxSlug, terms ) => {
		setTermFilters( ( prev ) => {
			const next = { ...prev };
			if ( ! terms || ! terms.length ) {
				delete next[ taxSlug ];
			} else {
				next[ taxSlug ] = terms;
			}
			return next;
		} );
	};

	const isSelected = ( id ) => posts.some( ( p ) => p.id === id );

	/**
	 * Add a picked result to the block's selection.
	 *
	 * The picker results list only carries the minimal fields needed for
	 * the option label (id, post_type, title, date_formatted, permalink),
	 * so this fetches the full payload (thumbnail, excerpt, dimensions,
	 * author) via context=view + include=[id] before storing it on the
	 * block. The editor preview + frontend render both rely on the full
	 * payload shape from CLOE_Render::build_post_payload.
	 *
	 * @param {Object} pickerItem A row from the picker results list.
	 */
	const addPost = ( pickerItem ) => {
		if ( isSelected( pickerItem.id ) ) {
			return;
		}

		apiFetch( {
			path: addQueryArgs( `${ REST_NAMESPACE }/search`, {
				include: [ pickerItem.id ],
				post_type: [ pickerItem.post_type ],
				context: 'view',
				per_page: 1,
			} ),
		} )
			.then( ( data ) => {
				const full = Array.isArray( data ) && data[ 0 ];
				if ( ! full || ! full.id ) {
					return;
				}
				// Re-check inside the resolve in case the user clicked the
				// same item twice while the request was in flight.
				if ( isSelected( full.id ) ) {
					return;
				}
				setAttributes( { posts: [ ...posts, full ] } );
			} )
			.catch( ( err ) => {
				setError(
					err.message ||
						__(
							'Could not load that post.',
							'collect-local-oembed'
						)
				);
			} );
	};

	const removePost = ( id ) => {
		setAttributes( { posts: posts.filter( ( p ) => p.id !== id ) } );
	};

	const movePost = ( id, dir ) => {
		const idx = posts.findIndex( ( p ) => p.id === id );
		if ( idx < 0 ) {
			return;
		}
		const target = idx + dir;
		if ( target < 0 || target >= posts.length ) {
			return;
		}
		const next = [ ...posts ];
		const [ moved ] = next.splice( idx, 1 );
		next.splice( target, 0, moved );
		setAttributes( { posts: next } );
	};

	const taxFilterControls = useMemo(
		() =>
			taxonomies.map( ( tax ) => (
				<TaxonomyTermFilter
					key={ tax.slug }
					taxonomy={ tax }
					value={ termFilters[ tax.slug ] || [] }
					onChange={ ( terms ) => setTermsForTax( tax.slug, terms ) }
				/>
			) ),
		[ taxonomies, termFilters ]
	);

	return (
		<>
			<BlockControls>
				<ToolbarGroup>
					<ToolbarButton
						icon={ editMode ? previewIcon : editIcon }
						label={
							editMode
								? __( 'Show preview', 'collect-local-oembed' )
								: __( 'Edit selection', 'collect-local-oembed' )
						}
						isPressed={ editMode }
						onClick={ () => setEditMode( ( v ) => ! v ) }
					/>
				</ToolbarGroup>
			</BlockControls>

			<InspectorControls>
				<PanelBody
					title={ sprintf(
						/* translators: %d: number of selected posts */
						__( 'Selection (%d)', 'collect-local-oembed' ),
						posts.length
					) }
					initialOpen
				>
					<p style={ { marginTop: 0, color: '#666' } }>
						{ editMode
							? __(
									'Search, filter, and pick posts in the canvas.',
									'collect-local-oembed'
							  )
							: __(
									'Switch to the edit view to change the selection.',
									'collect-local-oembed'
							  ) }
					</p>
					<Button
						variant="secondary"
						onClick={ () => setEditMode( ( v ) => ! v ) }
					>
						{ editMode
							? __( 'Show preview', 'collect-local-oembed' )
							: __( 'Edit selection', 'collect-local-oembed' ) }
					</Button>
				</PanelBody>

				<PanelBody
					title={ __( 'Card sizing', 'collect-local-oembed' ) }
					initialOpen={ false }
				>
					<RangeControl
						__nextHasNoMarginBottom
						label={ __( 'Max width (px)', 'collect-local-oembed' ) }
						help={ __(
							'Constrain each card to a maximum width. Leave at 0 for no constraint.',
							'collect-local-oembed'
						) }
						value={ maxWidth }
						min={ 0 }
						max={ 1500 }
						step={ 10 }
						allowReset
						resetFallbackValue={ 500 }
						onChange={ ( value ) =>
							setAttributes( {
								maxWidth: value === undefined ? 500 : value,
							} )
						}
					/>

					<RangeControl
						__nextHasNoMarginBottom
						label={ __(
							'Gap between cards (px)',
							'collect-local-oembed'
						) }
						help={ __(
							'Vertical space between stacked cards.',
							'collect-local-oembed'
						) }
						value={ cardGap }
						min={ 0 }
						max={ 100 }
						step={ 2 }
						allowReset
						resetFallbackValue={ 24 }
						onChange={ ( value ) =>
							setAttributes( {
								cardGap: value === undefined ? 24 : value,
							} )
						}
					/>
				</PanelBody>
			</InspectorControls>

			<div { ...blockProps }>
				{ editMode ? (
					<EditorPanel
						search={ search }
						setSearch={ setSearch }
						postTypes={ postTypes }
						selectedTypes={ selectedTypes }
						togglePostType={ togglePostType }
						showTaxFilters={ showTaxFilters }
						taxFilterControls={ taxFilterControls }
						results={ results }
						loadingResults={ loadingResults }
						loadingMore={ loadingMore }
						hasMore={ hasMore }
						loadMore={ loadMore }
						error={ error }
						posts={ posts }
						isSelected={ isSelected }
						addPost={ addPost }
						removePost={ removePost }
						movePost={ movePost }
						onDone={ () => setEditMode( false ) }
					/>
				) : posts.length === 0 ? (
					<Placeholder
						icon="format-aside"
						label={ __( 'Collect Local oEmbed', 'collect-local-oembed' ) }
						instructions={ __(
							'Pick local posts to render as embed-style cards.',
							'collect-local-oembed'
						) }
					>
						<Button
							variant="primary"
							onClick={ () => setEditMode( true ) }
						>
							{ __( 'Choose posts', 'collect-local-oembed' ) }
						</Button>
					</Placeholder>
				) : (
					<ul className="cloe-list cloe-list--editor">
						{ posts.map( ( p ) => (
							<EditorCard
								key={ p.id }
								post={ p }
								siteName={ siteName }
								siteIconUrl={ siteIconUrl }
								style={ cardStyle }
							/>
						) ) }
					</ul>
				) }
			</div>
		</>
	);
}

/**
 * In-canvas picker panel.
 *
 * Two columns: search-filtered results on the left, the current
 * selection (with reorder + remove controls) on the right. Driven
 * entirely by props from the parent Edit component.
 *
 * @param {Object}   props
 * @param {string}   props.search             Current search term.
 * @param {Function} props.setSearch          Search term setter.
 * @param {Array}    props.postTypes          All viewable post types.
 * @param {string[]} props.selectedTypes      Slugs of post types in scope.
 * @param {Function} props.togglePostType     Toggle a post-type filter.
 * @param {boolean}  props.showTaxFilters     Whether to show the taxonomy section.
 * @param {Array}    props.taxFilterControls  Memoised <TaxonomyTermFilter> elements.
 * @param {Array}    props.results            Current page of picker results.
 * @param {boolean}  props.loadingResults     Initial-page loading flag.
 * @param {boolean}  props.loadingMore        Load-more loading flag.
 * @param {boolean}  props.hasMore            Whether more pages remain.
 * @param {Function} props.loadMore           Fetch the next page.
 * @param {string}   props.error              Error message to surface, if any.
 * @param {Array}    props.posts              Currently selected posts.
 * @param {Function} props.isSelected         (id) => boolean.
 * @param {Function} props.addPost            Add a picker row to the selection.
 * @param {Function} props.removePost         Remove a selected post by ID.
 * @param {Function} props.movePost           Move a selected post up/down.
 * @param {Function} props.onDone             Exit the picker into preview mode.
 */
function EditorPanel( {
	search,
	setSearch,
	postTypes,
	selectedTypes,
	togglePostType,
	showTaxFilters,
	taxFilterControls,
	results,
	loadingResults,
	loadingMore,
	hasMore,
	loadMore,
	error,
	posts,
	isSelected,
	addPost,
	removePost,
	movePost,
	onDone,
} ) {
	return (
		<div className="cloe-editor-panel">
			<header className="cloe-editor-panel__header">
				<h2 className="cloe-editor-panel__title">
					{ __( 'Choose posts', 'collect-local-oembed' ) }
				</h2>
				<Button variant="primary" onClick={ onDone }>
					{ sprintf(
						/* translators: %d: number of selected posts */
						__( 'Done (%d selected)', 'collect-local-oembed' ),
						posts.length
					) }
				</Button>
			</header>

			<div className="cloe-editor-panel__filters">
				<TextControl
					__nextHasNoMarginBottom
					label={ __( 'Search', 'collect-local-oembed' ) }
					value={ search }
					onChange={ setSearch }
					placeholder={ __(
						'Search by title…',
						'collect-local-oembed'
					) }
				/>

				<div className="cloe-editor-panel__types">
					<p className="cloe-editor-panel__label">
						{ __( 'Post types', 'collect-local-oembed' ) }
					</p>
					<div className="cloe-editor-panel__type-row">
						{ postTypes.map( ( type ) => (
							<CheckboxControl
								__nextHasNoMarginBottom
								key={ type.slug }
								label={ type.name }
								checked={ selectedTypes.includes(
									type.slug
								) }
								onChange={ ( checked ) =>
									togglePostType( type.slug, checked )
								}
							/>
						) ) }
					</div>
				</div>

				{ showTaxFilters && (
					<div className="cloe-editor-panel__tax">
						<p className="cloe-editor-panel__label">
							{ __(
								'Filter by taxonomy',
								'collect-local-oembed'
							) }
						</p>
						{ taxFilterControls }
					</div>
				) }
			</div>

			<div className="cloe-editor-panel__columns">
				<section className="cloe-editor-panel__col">
					<h3 className="cloe-editor-panel__col-title">
						{ sprintf(
							/* translators: %d: number of result rows */
							__( 'Results (%d)', 'collect-local-oembed' ),
							results.length
						) }
					</h3>
					{ error && (
						<Notice status="error" isDismissible={ false }>
							{ error }
						</Notice>
					) }
					{ loadingResults && <Spinner /> }
					{ ! loadingResults && results.length === 0 && ! error && (
						<p className="cloe-editor-panel__empty">
							{ __( 'No matches.', 'collect-local-oembed' ) }
						</p>
					) }
					<ul className="cloe-editor-panel__list">
						{ results.map( ( item ) => {
							const already = isSelected( item.id );
							return (
								<li
									key={ item.id }
									className="cloe-editor-panel__result"
								>
									<button
										type="button"
										className="cloe-editor-panel__result-btn"
										onClick={ () => addPost( item ) }
										disabled={ already }
									>
										<span className="cloe-editor-panel__result-title">
											{ displayTitle( item.title ) }
										</span>
										<span className="cloe-editor-panel__result-meta">
											{ item.post_type } ·{ ' ' }
											{ item.date_formatted }
										</span>
								</button>
							</li>
						);
					} ) }
				</ul>

				{ hasMore && ! loadingResults && (
					<div className="cloe-editor-panel__load-more">
						<Button
							variant="secondary"
							onClick={ loadMore }
							disabled={ loadingMore }
							isBusy={ loadingMore }
						>
							{ loadingMore
								? __(
										'Loading…',
										'collect-local-oembed'
								  )
								: __(
										'Load more',
										'collect-local-oembed'
								  ) }
						</Button>
					</div>
				) }
				</section>

				<section className="cloe-editor-panel__col">
					<h3 className="cloe-editor-panel__col-title">
						{ sprintf(
							/* translators: %d: number of selected posts */
							__( 'Selected (%d)', 'collect-local-oembed' ),
							posts.length
						) }
					</h3>
					{ posts.length === 0 ? (
						<p className="cloe-editor-panel__empty">
							{ __(
								'None yet — pick from results.',
								'collect-local-oembed'
							) }
						</p>
					) : (
						<ul className="cloe-editor-panel__list">
							{ posts.map( ( p, idx ) => (
								<li
									key={ p.id }
									className="cloe-editor-panel__selected"
								>
									<span className="cloe-editor-panel__selected-title">
										{ displayTitle( p.title ) }
									</span>
									<div className="cloe-editor-panel__selected-actions">
										<Button
											size="small"
											icon={ chevronUp }
											label={ __(
												'Move up',
												'collect-local-oembed'
											) }
											onClick={ () =>
												movePost( p.id, -1 )
											}
											disabled={ idx === 0 }
										/>
										<Button
											size="small"
											icon={ chevronDown }
											label={ __(
												'Move down',
												'collect-local-oembed'
											) }
											onClick={ () =>
												movePost( p.id, 1 )
											}
											disabled={
												idx === posts.length - 1
											}
										/>
										<Button
											size="small"
											icon={ trash }
											isDestructive
											label={ __(
												'Remove',
												'collect-local-oembed'
											) }
											onClick={ () =>
												removePost( p.id )
											}
										/>
									</div>
								</li>
							) ) }
						</ul>
					) }
				</section>
			</div>
		</div>
	);
}

/**
 * Editor preview card.
 *
 * Mirrors the frontend's wp-embed markup so the same style.scss rules
 * style it consistently in the editor. Shape detection (rectangular vs
 * square) intentionally matches core's embed-content.php logic so the
 * preview matches what the PHP render produces.
 *
 * @param {Object} props
 * @param {Object} props.post         Full post payload (build_post_payload shape).
 * @param {string} props.siteName     Site title for the footer.
 * @param {string} props.siteIconUrl  Site icon URL for the footer.
 * @param {Object} [props.style]      Inline style applied to the <li> (e.g. max-width).
 */
function EditorCard( { post: p, siteName, siteIconUrl, style } ) {
	const isProduct = 'product' === p.post_type;
	const aspectRatio =
		p.thumbnail_width && p.thumbnail_height
			? p.thumbnail_width / p.thumbnail_height
			: 1;
	// Shape rule matches core's embed-content.php so editor + frontend agree.
	const shape = aspectRatio >= 1.75 ? 'rectangular' : 'square';

	return (
		<li className="cloe-card wp-embed" style={ style }>
			{ shape === 'rectangular' && p.thumbnail && (
				<div className="wp-embed-featured-image rectangular">
					<a href={ p.permalink || '#' } onClick={ preventNav }>
						<img src={ p.thumbnail } alt="" />
					</a>
				</div>
			) }

			<p className="wp-embed-heading">
				<a href={ p.permalink || '#' } onClick={ preventNav }>
					{ displayTitle( p.title ) }
				</a>
			</p>

			{ shape === 'square' && p.thumbnail && (
				<div className="wp-embed-featured-image square">
					<a href={ p.permalink || '#' } onClick={ preventNav }>
						<img src={ p.thumbnail } alt="" />
					</a>
				</div>
			) }

			{ p.excerpt && (
				<div className="wp-embed-excerpt">
					<p>{ p.excerpt }</p>
				</div>
			) }

			{ isProduct && (
				<p>
					<a
						className="wp-embed-more wc-embed-button"
						href={ p.permalink || '#' }
						onClick={ preventNav }
					>
						{ __( 'Buy now', 'collect-local-oembed' ) }
					</a>{ ' ' }
					<a
						className="wp-embed-more wc-embed-button"
						href={ p.permalink || '#' }
						onClick={ preventNav }
					>
						{ __( 'Read more', 'collect-local-oembed' ) }
					</a>
				</p>
			) }

			<div className="wp-embed-footer">
				<div className="wp-embed-site-title">
					<a href="#" onClick={ preventNav }>
						<img
							src={ siteIconUrl }
							className="wp-embed-site-icon"
							alt=""
							width="32"
							height="32"
						/>
						<span>{ siteName }</span>
					</a>
				</div>

				<div className="wp-embed-meta">
					{ ! isProduct && (
						<div className="wp-embed-comments">
							<a href="#" onClick={ preventNav }>
								<span className="dashicons dashicons-admin-comments" />
								0
							</a>
						</div>
					) }
					<div className="wp-embed-share">
						<button
							type="button"
							className="wp-embed-share-dialog-open"
							disabled
						>
							<span className="dashicons dashicons-share" />
						</button>
					</div>
				</div>
			</div>
		</li>
	);
}

/**
 * Multi-select term picker for a single taxonomy.
 *
 * Fetches the taxonomy's terms on mount (capped at 100), renders a
 * FormTokenField of suggestions, and reports the selected term IDs
 * back to the parent.
 *
 * @param {Object}   props
 * @param {Object}   props.taxonomy             Taxonomy meta ({ slug, name, rest_base }).
 * @param {number[]} props.value                Selected term IDs.
 * @param {Function} props.onChange             Called with the new term ID array.
 */
function TaxonomyTermFilter( { taxonomy, value, onChange } ) {
	const [ allTerms, setAllTerms ] = useState( [] );
	const [ loading, setLoading ] = useState( false );

	useEffect( () => {
		if ( ! taxonomy.rest_base ) {
			return;
		}
		setLoading( true );
		apiFetch( {
			path: addQueryArgs( `/wp/v2/${ taxonomy.rest_base }`, {
				per_page: 100,
				_fields: 'id,name,slug',
			} ),
		} )
			.then( ( data ) => setAllTerms( Array.isArray( data ) ? data : [] ) )
			.catch( () => setAllTerms( [] ) )
			.finally( () => setLoading( false ) );
	}, [ taxonomy.rest_base ] );

	const suggestions = allTerms.map( ( t ) => t.name );
	const tokenValue = value
		.map( ( id ) => {
			const found = allTerms.find( ( t ) => t.id === id );
			return found ? found.name : null;
		} )
		.filter( Boolean );

	return (
		<FormTokenField
			label={ taxonomy.name + ( loading ? '…' : '' ) }
			value={ tokenValue }
			suggestions={ suggestions }
			onChange={ ( tokens ) => {
				const ids = tokens
					.map( ( name ) => {
						const found = allTerms.find( ( t ) => t.name === name );
						return found ? found.id : null;
					} )
					.filter( Boolean );
				onChange( ids );
			} }
			__experimentalExpandOnFocus
		/>
	);
}
