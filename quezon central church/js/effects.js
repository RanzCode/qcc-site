/*
 * Motion & depth effects for the public pages.
 *
 * Purely progressive enhancement - content never depends on this file.
 * Everything that moves is skipped when the visitor asks for reduced
 * motion, and the pointer-driven pieces only run on devices with a real
 * mouse/trackpad (no tilt on touch screens).
 *
 *   - Header: adds .is-scrolled once the page scrolls (glass + shadow).
 *   - Mobile menu: keeps the toggle's aria-expanded in sync; Esc closes.
 *   - Scroll reveal: section headings and cards fade/rise into place,
 *     staggered per batch - including cards other scripts add later
 *     (events, sermons, playlists, stories).
 *   - Tilt: pointer-tracked 3D tilt + soft sheen on content cards.
 *   - Hero parallax: the hero photo drifts slower than the page
 *     (screens >= 768px only).
 *
 * The CSS half of all this lives in the "MOTION & DEPTH" section at the
 * end of styles.css.
 */
(function () {
    'use strict';

    var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
    var wideScreen = window.matchMedia('(min-width: 768px)');

    function onMediaChange(query, handler) {
        if (query.addEventListener) query.addEventListener('change', handler);
        else if (query.addListener) query.addListener(handler); // Safari < 14
    }

    function rafThrottle(fn) {
        var queued = false;
        return function () {
            if (queued) return;
            queued = true;
            requestAnimationFrame(function () {
                queued = false;
                fn();
            });
        };
    }

    // ---------------------------------------------------------------
    // Header
    // ---------------------------------------------------------------
    function initHeader() {
        var header = document.querySelector('.header');
        if (!header) return;

        var update = function () {
            header.classList.toggle('is-scrolled', window.scrollY > 8);
        };
        window.addEventListener('scroll', rafThrottle(update), { passive: true });
        update();
    }

    // script.js owns opening/closing the menu (it toggles .active); this
    // only mirrors that state for assistive tech and adds Esc-to-close.
    function initMobileMenu() {
        var button = document.getElementById('mobileMenuBtn');
        var menu = document.getElementById('mobileMenu');
        if (!button || !menu) return;

        var sync = function () {
            button.setAttribute('aria-expanded', menu.classList.contains('active') ? 'true' : 'false');
        };
        if ('MutationObserver' in window) {
            new MutationObserver(sync).observe(menu, { attributes: true, attributeFilter: ['class'] });
        }
        sync();

        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && menu.classList.contains('active')) {
                menu.classList.remove('active');
                button.focus();
            }
        });
    }

    // ---------------------------------------------------------------
    // Scroll reveal
    // ---------------------------------------------------------------
    var REVEAL_SELECTOR = [
        '.section-header',
        'main section > .container > .section-title',
        '.section-cta',
        '.media-subsection > .subsection-title',
        '.worship-card',
        '.event-card',
        '.yt-video',
        '.media-card',
        '.donation-content',
        '.contact-info',
        '.contact-map',
        '.story-content',
        '.story-image',
        '.mission-card',
        '.vision-card',
        '.value-card',
        '.leader-card',
        '.ministry-card',
        '.belief-item',
        '.join-us-content',
        '.schedule-container',
        '.join-us-section',
        '.expect-card',
        '.expect-note',
        '.livestream-container',
        '.service-item',
        '.calendar-container',
        '.featured-content > *',
        '.category-card',
        '.calendar-content',
        '.donation-tabs',
        '.impact-card',
        '.testimonial-card',
        '.story-form-container',
        '.faq-item',
        '.contact-content',
        '.contact-info-card',
        '.contact-form-container',
        '.contact-map-container',
        '.newsletter-content',
        '.subscribe-content',
        '.sabbath-school-grid > *'
    ].join(',');

    // Never animate the hero (it has its own entrance) or the chat UI.
    var REVEAL_EXCLUDE = '.hero, .chat-widget, .messenger-modal';
    var STAGGER_MS = 80;
    var MAX_STAGGER_STEPS = 6;

    function initReveal() {
        if (reduceMotion.matches || !('IntersectionObserver' in window)) return;

        var observer = new IntersectionObserver(function (entries) {
            // Stagger whatever arrives together, in reading order.
            var arriving = entries
                .filter(function (entry) { return entry.isIntersecting; })
                .sort(function (a, b) {
                    return (a.boundingClientRect.top - b.boundingClientRect.top) ||
                        (a.boundingClientRect.left - b.boundingClientRect.left);
                });

            arriving.forEach(function (entry, index) {
                var el = entry.target;
                observer.unobserve(el);
                el.style.setProperty('--reveal-delay', Math.min(index, MAX_STAGGER_STEPS) * STAGGER_MS + 'ms');
                el.classList.add('is-revealed');
                // Drop the delay afterwards so hover transitions respond instantly.
                window.setTimeout(function () {
                    el.style.removeProperty('--reveal-delay');
                }, 1500 + index * STAGGER_MS);
            });
        }, { threshold: 0.08, rootMargin: '0px 0px -6% 0px' });

        var register = function (root) {
            var found = [];
            if (root.matches && root.matches(REVEAL_SELECTOR)) found.push(root);
            if (root.querySelectorAll) {
                found = found.concat(Array.prototype.slice.call(root.querySelectorAll(REVEAL_SELECTOR)));
            }
            found.forEach(function (el) {
                if (el.hasAttribute('data-reveal') || el.closest(REVEAL_EXCLUDE)) return;
                el.setAttribute('data-reveal', '');
                observer.observe(el);
            });
        };

        var main = document.querySelector('main') || document.body;
        register(main);

        // Pick up cards rendered later by script.js and friends.
        if ('MutationObserver' in window) {
            new MutationObserver(function (mutations) {
                mutations.forEach(function (mutation) {
                    mutation.addedNodes.forEach(function (node) {
                        if (node.nodeType === 1) register(node);
                    });
                });
            }).observe(main, { childList: true, subtree: true });
        }
    }

    // ---------------------------------------------------------------
    // 3D tilt
    // ---------------------------------------------------------------
    // Sermon / playlist cards (.yt-video) are deliberately left out: they
    // are mostly a YouTube iframe, which swallows pointer events, so the
    // tilt would freeze mid-move. They get a CSS lift-toward-you instead.
    var TILT_SELECTOR = [
        '.event-card',
        '.worship-card',
        '.ministry-card',
        '.value-card',
        '.impact-card',
        '.category-card',
        '.mission-card',
        '.vision-card',
        '.leader-card',
        '.contact-info-card'
    ].join(',');
    var MAX_TILT_DEG = 6;

    function attachTilt(card) {
        if (card.hasAttribute('data-tilt')) return;
        card.setAttribute('data-tilt', '');
        card.classList.add('fx-tilt');

        var rect = null;
        var x = 0.5;
        var y = 0.5;
        var frame = 0;

        var apply = function () {
            frame = 0;
            card.style.setProperty('--rx', ((0.5 - y) * MAX_TILT_DEG * 2).toFixed(2) + 'deg');
            card.style.setProperty('--ry', ((x - 0.5) * MAX_TILT_DEG * 2).toFixed(2) + 'deg');
            card.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
            card.style.setProperty('--my', (y * 100).toFixed(1) + '%');
        };

        card.addEventListener('pointerenter', function (event) {
            if (event.pointerType === 'touch') return;
            // Measure once on entry: measuring while tilted would feed the
            // tilt back into itself and make the card wobble.
            rect = card.getBoundingClientRect();
            card.classList.add('is-tilting');
        });

        card.addEventListener('pointermove', function (event) {
            if (event.pointerType === 'touch') return;
            if (!rect) rect = card.getBoundingClientRect();
            x = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1);
            y = Math.min(Math.max((event.clientY - rect.top) / rect.height, 0), 1);
            if (!frame) frame = requestAnimationFrame(apply);
        });

        card.addEventListener('pointerleave', function () {
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            rect = null;
            card.classList.remove('is-tilting');
            card.style.setProperty('--rx', '0deg');
            card.style.setProperty('--ry', '0deg');
        });

        // A scroll while hovering moves the card under the pointer.
        window.addEventListener('scroll', function () { rect = null; }, { passive: true });
    }

    function initTilt() {
        if (reduceMotion.matches || !finePointer.matches) return;

        var scan = function (root) {
            if (root.matches && root.matches(TILT_SELECTOR)) attachTilt(root);
            if (root.querySelectorAll) {
                Array.prototype.forEach.call(root.querySelectorAll(TILT_SELECTOR), attachTilt);
            }
        };

        var main = document.querySelector('main') || document.body;
        scan(main);

        if ('MutationObserver' in window) {
            new MutationObserver(function (mutations) {
                mutations.forEach(function (mutation) {
                    mutation.addedNodes.forEach(function (node) {
                        if (node.nodeType === 1) scan(node);
                    });
                });
            }).observe(main, { childList: true, subtree: true });
        }
    }

    // ---------------------------------------------------------------
    // Hero parallax
    // ---------------------------------------------------------------
    // styles.css gives .fx-parallax heroes a photo that starts 15% above
    // the hero's top edge; the photo moves down by at most 15% of the
    // hero's height, so its edge never shows.
    var PARALLAX_RATE = 0.15;

    function initHeroParallax() {
        var hero = document.querySelector('.hero');
        if (!hero || !hero.querySelector('.hero-image')) return;

        var heroHeight = hero.offsetHeight;
        var active = false;

        var update = function () {
            var travelled = Math.min(Math.max(window.scrollY, 0), heroHeight);
            hero.style.setProperty('--hero-shift', (travelled * PARALLAX_RATE).toFixed(1) + 'px');
        };
        var onScroll = rafThrottle(update);
        var onResize = rafThrottle(function () {
            heroHeight = hero.offsetHeight;
            update();
        });

        var evaluate = function () {
            var shouldRun = !reduceMotion.matches && wideScreen.matches;
            if (shouldRun === active) return;
            active = shouldRun;
            hero.classList.toggle('fx-parallax', active);
            if (active) {
                window.addEventListener('scroll', onScroll, { passive: true });
                window.addEventListener('resize', onResize);
                onResize();
            } else {
                window.removeEventListener('scroll', onScroll);
                window.removeEventListener('resize', onResize);
                hero.style.removeProperty('--hero-shift');
            }
        };

        evaluate();
        onMediaChange(wideScreen, evaluate);
        onMediaChange(reduceMotion, evaluate);
    }

    function init() {
        initHeader();
        initMobileMenu();
        initReveal();
        initTilt();
        initHeroParallax();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
