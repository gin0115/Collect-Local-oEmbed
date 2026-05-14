/**
 * Frontend behaviour for the share dialog on each card.
 *
 * Why we can't just enqueue core's wp-embed-template.js:
 *  - It uses document.querySelector('.wp-embed-share-dialog') and friends,
 *    which only ever returns the first dialog on the page. In our render
 *    each card has its own dialog, so the script would only wire up the
 *    first card and cross-talk the rest.
 *  - It expects to live in the iframe context (window.parent.postMessage,
 *    secret from window.location.hash) — none of which applies inline.
 *
 * Strategy: delegated click + keydown on document, scope every lookup to
 * the .wp-embed ancestor of the clicked element so each card's dialog,
 * tabs, and inputs stay independent.
 */

( function () {
	'use strict';

	/**
	 * Reveal the share dialog for the card that owns the given opener
	 * button. Moves focus into the dialog's currently-selected tab so
	 * keyboard users land somewhere useful.
	 *
	 * @param {HTMLElement} opener The .wp-embed-share-dialog-open button.
	 */
	function openDialog( opener ) {
		var card = opener.closest( '.wp-embed' );
		if ( ! card ) {
			return;
		}
		var dialog = card.querySelector( '.wp-embed-share-dialog' );
		if ( ! dialog ) {
			return;
		}
		dialog.classList.remove( 'hidden' );

		var selectedTab = dialog.querySelector(
			'.wp-embed-share-tab-button button[aria-selected="true"]'
		);
		if ( selectedTab ) {
			selectedTab.focus();
		}
	}

	/**
	 * Hide the given dialog and return focus to its card's opener button.
	 *
	 * @param {HTMLElement|null} dialog The .wp-embed-share-dialog element to hide.
	 */
	function closeDialog( dialog ) {
		if ( ! dialog ) {
			return;
		}
		dialog.classList.add( 'hidden' );

		var card = dialog.closest( '.wp-embed' );
		if ( card ) {
			var opener = card.querySelector( '.wp-embed-share-dialog-open' );
			if ( opener ) {
				opener.focus();
			}
		}
	}

	/**
	 * Move the active tab inside a single share dialog. Updates
	 * aria-selected / tabindex on the buttons and aria-hidden on the
	 * corresponding tab panels so CSS [aria-hidden="true"] { display:none }
	 * picks up the change.
	 *
	 * @param {HTMLElement} newTab The button[role="tab"] becoming active.
	 */
	function switchTab( newTab ) {
		var dialog = newTab.closest( '.wp-embed-share-dialog' );
		if ( ! dialog ) {
			return;
		}

		var currentTab = dialog.querySelector(
			'.wp-embed-share-tab-button button[aria-selected="true"]'
		);

		if ( currentTab && currentTab !== newTab ) {
			currentTab.setAttribute( 'aria-selected', 'false' );
			currentTab.setAttribute( 'tabindex', '-1' );
			var currentPanelId = currentTab.getAttribute( 'aria-controls' );
			if ( currentPanelId ) {
				var currentPanel = document.getElementById( currentPanelId );
				if ( currentPanel ) {
					currentPanel.setAttribute( 'aria-hidden', 'true' );
				}
			}
		}

		newTab.setAttribute( 'aria-selected', 'true' );
		newTab.setAttribute( 'tabindex', '0' );
		var newPanelId = newTab.getAttribute( 'aria-controls' );
		if ( newPanelId ) {
			var newPanel = document.getElementById( newPanelId );
			if ( newPanel ) {
				newPanel.setAttribute( 'aria-hidden', 'false' );
			}
		}
	}

	document.addEventListener( 'click', function ( event ) {
		var target = event.target;
		if ( ! target || ! target.closest ) {
			return;
		}

		// Only act inside our block — avoids fighting native WP embeds on
		// the same page (those have their own iframe-scoped script).
		var scope = target.closest( '.wp-block-collect-local-oembed-posts' );
		if ( ! scope ) {
			return;
		}

		var opener = target.closest( '.wp-embed-share-dialog-open' );
		if ( opener ) {
			openDialog( opener );
			return;
		}

		var closer = target.closest( '.wp-embed-share-dialog-close' );
		if ( closer ) {
			closeDialog( closer.closest( '.wp-embed-share-dialog' ) );
			return;
		}

		if (
			target.matches &&
			target.matches( '.wp-embed-share-tab-button button' )
		) {
			switchTab( target );
			return;
		}

		// Click anywhere in a share input → select its contents so the
		// user can copy without having to drag-select.
		var shareInput = target.closest( '.wp-embed-share-input' );
		if ( shareInput && typeof shareInput.select === 'function' ) {
			shareInput.select();
		}
	} );

	document.addEventListener( 'keydown', function ( event ) {
		// Escape closes any open dialog inside our block.
		if ( event.key === 'Escape' || event.keyCode === 27 ) {
			var openDialogs = document.querySelectorAll(
				'.wp-block-collect-local-oembed-posts .wp-embed-share-dialog:not(.hidden)'
			);
			for ( var i = 0; i < openDialogs.length; i++ ) {
				closeDialog( openDialogs[ i ] );
			}
			return;
		}

		// Left / Right arrow navigates between share dialog tabs.
		if ( event.keyCode !== 37 && event.keyCode !== 39 ) {
			return;
		}

		var target = event.target;
		if (
			! target ||
			! target.matches ||
			! target.matches( '.wp-embed-share-tab-button button' )
		) {
			return;
		}

		var currentLi = target.parentElement;
		var newLi =
			event.keyCode === 37
				? currentLi.previousElementSibling
				: currentLi.nextElementSibling;

		if ( document.documentElement.getAttribute( 'dir' ) === 'rtl' ) {
			newLi =
				event.keyCode === 37
					? currentLi.nextElementSibling
					: currentLi.previousElementSibling;
		}

		if ( ! newLi ) {
			return;
		}

		var newButton = newLi.querySelector( 'button' );
		if ( newButton ) {
			switchTab( newButton );
			newButton.focus();
		}
	} );
} )();
