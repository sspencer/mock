// Color themes for the admin UI: the palettes in gradients.css, each drawn
// over the light or dark base theme in style.css.
export const THEME_COOKIE = 'mock-theme';

export const THEMES = [
    { id: 'indigo-hour', name: 'Indigo Hour', dark: true },
    { id: 'cedar-smoke', name: 'Cedar Smoke', dark: true },
    { id: 'moon-haze', name: 'Moon Haze', dark: true },
    { id: 'kyoto-dusk', name: 'Kyoto Dusk', dark: true },
    { id: 'harbor-dawn', name: 'Harbor Dawn', dark: true },
    { id: 'moss-light', name: 'Moss Light', dark: false },
    { id: 'yuzu-grove', name: 'Yuzu Grove', dark: false },
    { id: 'aurora-field', name: 'Aurora Field', dark: true },
    { id: 'sage-horizon', name: 'Sage Horizon', dark: true },
    { id: 'kelp-forest', name: 'Kelp Forest', dark: true },
    { id: 'low-tide', name: 'Low Tide', dark: false },
    { id: 'fuji-morning', name: 'Fuji Morning', dark: false },
    { id: 'snow-country', name: 'Snow Country', dark: false },
    { id: 'lantern-dusk', name: 'Lantern Dusk', dark: true },
    { id: 'tottori-dunes', name: 'Tottori Dunes', dark: true },
    { id: 'autumn-ridge', name: 'Autumn Ridge', dark: true },
    { id: 'persimmon-haze', name: 'Persimmon Haze', dark: false },
    { id: 'plum-ember', name: 'Plum Ember', dark: true },
    { id: 'shrine-gate', name: 'Shrine Gate', dark: true },
    { id: 'red-horizon', name: 'Red Horizon', dark: true },
];

// themeFromCookie returns the theme saved in a document.cookie string, or null.
export function themeFromCookie(cookie) {
    for (const part of (cookie || '').split(';')) {
        const [name, value] = part.trim().split('=');
        if (name === THEME_COOKIE) return THEMES.find(theme => theme.id === value) || null;
    }
    return null;
}

// The themes shown before one is picked, by system color scheme; close to the base themes.
export const DEFAULT_LIGHT = 'snow-country';
export const DEFAULT_DARK = 'harbor-dawn';

export function defaultTheme(prefersDark) {
    const id = prefersDark ? DEFAULT_DARK : DEFAULT_LIGHT;
    return THEMES.find(theme => theme.id === id);
}

export function themeCookie(id) {
    return `${THEME_COOKIE}=${encodeURIComponent(id)}; Max-Age=31536000; Path=/; SameSite=Lax`;
}
