/*
 * Home hero: soft points of candle-light drifting upward behind the
 * livestream, with a gentle parallax that follows the mouse.
 *
 * Loaded only by index.html, as a module (so it never blocks parsing).
 * Three.js is fetched from the CDN *only* when all of these hold:
 *   - the visitor hasn't asked for reduced motion,
 *   - the viewport is at least 768px wide (phones keep the CSS glow),
 *   - the browser isn't in data-saver mode / on a 2G connection,
 *   - WebGL is available,
 * and even then only after the page has fully loaded and gone idle.
 * If anything fails (offline, CDN blocked, no WebGL) the static CSS glow
 * in .hero-fx simply stays as the backdrop.
 *
 * Rendering pauses whenever the hero is scrolled out of view or the tab
 * is hidden, and the scene tears itself down if the viewport shrinks
 * below 768px or reduced motion gets switched on.
 */

const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';

const host = document.querySelector('.hero-fx');
const hero = host ? host.closest('.hero') : null;

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const wideScreen = window.matchMedia('(min-width: 768px)');

function webglAvailable() {
    try {
        const probe = document.createElement('canvas');
        return Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
    } catch (error) {
        return false;
    }
}

function allowed() {
    if (!host || !hero) return false;
    if (reduceMotion.matches || !wideScreen.matches) return false;
    const connection = navigator.connection;
    if (connection && (connection.saveData || /(^|-)2g$/.test(connection.effectiveType || ''))) return false;
    return true;
}

function afterLoadAndIdle() {
    return new Promise((resolve) => {
        const idle = () => {
            if ('requestIdleCallback' in window) window.requestIdleCallback(() => resolve(), { timeout: 2500 });
            else window.setTimeout(resolve, 300);
        };
        if (document.readyState === 'complete') idle();
        else window.addEventListener('load', idle, { once: true });
    });
}

// A soft round sprite drawn once on a small canvas.
function glowTexture(THREE) {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.22, 'rgba(255,255,255,0.7)');
    gradient.addColorStop(0.55, 'rgba(255,255,255,0.14)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

const FIELD = { x: 320, y: 170, z: 140 }; // volume the lights drift through

function buildLayer(THREE, texture, { count, size, opacity, rise, sway }) {
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const phase = new Float32Array(count);
    const speed = new Float32Array(count);

    const palette = [
        new THREE.Color('#e6c97f'), // candle gold
        new THREE.Color('#f3dfae'), // pale gold
        new THREE.Color('#fff6e3'), // warm white
        new THREE.Color('#cfdcf5')  // a few cool glints
    ];
    const weights = [0.45, 0.25, 0.22, 0.08];

    for (let i = 0; i < count; i++) {
        positions[i * 3] = (Math.random() - 0.5) * FIELD.x;
        positions[i * 3 + 1] = (Math.random() - 0.5) * FIELD.y;
        positions[i * 3 + 2] = (Math.random() - 0.5) * FIELD.z;

        let pick = Math.random();
        let c = 0;
        while (c < weights.length - 1 && pick > weights[c]) pick -= weights[c++];
        colors[i * 3] = palette[c].r;
        colors[i * 3 + 1] = palette[c].g;
        colors[i * 3 + 2] = palette[c].b;

        phase[i] = Math.random() * Math.PI * 2;
        speed[i] = rise * (0.55 + Math.random() * 0.9);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const material = new THREE.PointsMaterial({
        size,
        map: texture,
        vertexColors: true,
        transparent: true,
        opacity,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true
    });

    const points = new THREE.Points(geometry, material);
    return { points, geometry, material, positions, phase, speed, sway, count };
}

function stepLayer(layer, dt, time) {
    const { positions, phase, speed, sway, count } = layer;
    const top = FIELD.y / 2;
    for (let i = 0; i < count; i++) {
        const iy = i * 3 + 1;
        positions[iy] += speed[i] * dt;
        // Wrap to the bottom once a light drifts out of the top.
        if (positions[iy] > top) positions[iy] -= FIELD.y;
        positions[i * 3] += Math.sin(time * 0.35 + phase[i]) * sway * dt;
    }
    layer.geometry.attributes.position.needsUpdate = true;
}

async function start() {
    if (!allowed() || !webglAvailable()) return;
    await afterLoadAndIdle();
    if (!allowed()) return;

    let THREE;
    try {
        THREE = await import(THREE_URL);
    } catch (error) {
        return; // offline / CDN blocked: the CSS glow stays.
    }

    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false, powerPreference: 'low-power' });
    } catch (error) {
        return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setClearColor(0x000000, 0);

    const canvas = renderer.domElement;
    canvas.className = 'hero-fx-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(55, 1, 1, 500);
    camera.position.set(0, 0, 120);

    const texture = glowTexture(THREE);
    const motes = buildLayer(THREE, texture, { count: 460, size: 3, opacity: 0.9, rise: 3.2, sway: 1.6 });
    const bokeh = buildLayer(THREE, texture, { count: 26, size: 18, opacity: 0.2, rise: 1.4, sway: 0.8 });
    const field = new THREE.Group();
    field.add(motes.points, bokeh.points);
    scene.add(field);

    // --- sizing ---
    const resize = () => {
        const width = host.clientWidth || 1;
        const height = host.clientHeight || 1;
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
    };
    resize();
    const resizeObserver = 'ResizeObserver' in window ? new ResizeObserver(resize) : null;
    if (resizeObserver) resizeObserver.observe(host);
    else window.addEventListener('resize', resize);

    // --- mouse parallax (the iframe swallows events over the video; fine) ---
    const pointer = { x: 0, y: 0 };
    const onPointerMove = (event) => {
        pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
        pointer.y = (event.clientY / window.innerHeight) * 2 - 1;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });

    // --- render loop, paused when off-screen or hidden ---
    let heroVisible = true;
    let frame = 0;
    let last = performance.now();
    let time = 0;
    let firstFrame = true;

    const loop = (now) => {
        frame = 0;
        const dt = Math.min((now - last) / 1000, 0.05);
        last = now;
        time += dt;

        stepLayer(motes, dt, time);
        stepLayer(bokeh, dt, time);
        field.rotation.y = Math.sin(time * 0.05) * 0.12;

        camera.position.x += (pointer.x * 9 - camera.position.x) * 0.03;
        camera.position.y += (-pointer.y * 5 - camera.position.y) * 0.03;
        camera.lookAt(0, 0, 0);

        renderer.render(scene, camera);
        if (firstFrame) {
            firstFrame = false;
            canvas.classList.add('is-ready');
        }
        if (heroVisible && !document.hidden) frame = window.requestAnimationFrame(loop);
    };

    // (Re)start the loop; resetting the clock avoids a jump after a pause.
    function schedule() {
        if (!frame && heroVisible && !document.hidden) {
            last = performance.now();
            frame = window.requestAnimationFrame(loop);
        }
    }

    function pause() {
        if (frame) window.cancelAnimationFrame(frame);
        frame = 0;
    }

    const visibilityObserver = new IntersectionObserver((entries) => {
        heroVisible = entries[0].isIntersecting;
        if (heroVisible) schedule();
        else pause();
    });
    visibilityObserver.observe(hero);

    const onVisibility = () => (document.hidden ? pause() : schedule());
    document.addEventListener('visibilitychange', onVisibility);

    // --- tear down if conditions stop holding ---
    const teardown = () => {
        if (allowed()) return;
        pause();
        visibilityObserver.disconnect();
        if (resizeObserver) resizeObserver.disconnect();
        else window.removeEventListener('resize', resize);
        window.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('visibilitychange', onVisibility);
        reduceMotion.removeEventListener?.('change', teardown);
        wideScreen.removeEventListener?.('change', teardown);
        [motes, bokeh].forEach((layer) => {
            layer.geometry.dispose();
            layer.material.dispose();
        });
        texture.dispose();
        renderer.dispose();
        canvas.remove();
    };
    reduceMotion.addEventListener?.('change', teardown);
    wideScreen.addEventListener?.('change', teardown);

    schedule();
}

start();
