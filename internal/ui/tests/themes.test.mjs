import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEMES, defaultTheme, themeCookie, themeFromCookie } from '../static/themes.mjs';

test('the theme cookie round-trips and ignores unknown values', () => {
    assert.equal(themeFromCookie(themeCookie('kelp-forest').split(';')[0]).id, 'kelp-forest');
    assert.equal(themeFromCookie('mock_token=x; mock-theme=red-horizon').id, 'red-horizon');
    assert.equal(themeFromCookie('mock-theme=dark'), null);
    assert.equal(themeFromCookie(''), null);
});

test('every palette has gradient colors and a style rule', () => {
    const gradients = readFileSync(new URL('../static/gradients.css', import.meta.url), 'utf8');
    const style = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');
    for (const theme of THEMES) {
        assert.ok(gradients.includes(`--gradient-${theme.id}:`), theme.id);
        assert.ok(style.includes(`[data-palette="${theme.id}"]`), theme.id);
    }
    assert.equal(THEMES.length, 20);
});

test('the default follows the system color scheme', () => {
    assert.ok(defaultTheme(true).dark);
    assert.ok(!defaultTheme(false).dark);
});
