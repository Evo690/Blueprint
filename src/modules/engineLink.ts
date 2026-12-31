/**
 * Where the standalone route engine page lives.
 *
 * The engine was moved out of the app shell into its own self-contained page
 * (`public/engine/index.html`), so the site only needs to link to it.
 */
export function enginePageHref(): string {
    if (typeof document === 'undefined') return 'engine/index.html';
    const base = document.baseURI.endsWith('/') ? document.baseURI : `${document.baseURI}/`;
    // Explicit file name: a directory request would fall back to the app shell.
    return new URL('engine/index.html', base).href;
}
