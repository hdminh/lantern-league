import type { Settings } from '../../contracts.ts';
import { h, uid } from '../dom.ts';
import { cleanName, NAME_MAX } from '../format.ts';
import { choice, screenHead, ticket } from './shared.ts';
import type { Host, Screen } from './shared.ts';

export function settingsScreen(host: Host, onBack: () => void): Screen {
  const start = host.settings();

  const nameId = uid('name');
  const name = h('input', {
    type: 'text',
    id: nameId,
    maxlength: NAME_MAX,
    autocomplete: 'off',
    spellcheck: 'false',
    'data-first': true,
    on: { change: () => saveName() },
  });

  function saveName(): void {
    const clean = cleanName(name.value) || host.settings().playerName;
    name.value = clean;
    if (clean !== host.settings().playerName) host.updateSettings({ playerName: clean });
  }

  const volumeId = uid('volume');
  const volumeText = h('output', { class: 'volume-text', for: volumeId });
  const volume = h('input', {
    type: 'range',
    id: volumeId,
    min: 0,
    max: 100,
    step: 5,
    on: {
      input: () => {
        showVolume();
        host.updateSettings({ volume: Number(volume.value) / 100 });
      },
      change: () => host.sound('select'),
    },
  });

  function showVolume(): void {
    volumeText.textContent = volume.value === '0' ? 'Off' : `${volume.value}%`;
    volume.style.setProperty('--fill', `${volume.value}%`);
  }

  const autoSwitch = choice(
    'Auto-switch player',
    [
      { value: 'on', content: ['On'] },
      { value: 'off', content: ['Off'] },
    ],
    start.autoSwitch ? 'on' : 'off',
    (value) => host.updateSettings({ autoSwitch: value === 'on' }),
  );
  const quality = choice<Settings['quality']>(
    'Graphics',
    [
      { value: 'low', content: ['Low'] },
      { value: 'high', content: ['High'] },
    ],
    start.quality,
    (value) => host.updateSettings({ quality: value }),
  );
  const camera = choice<Settings['camera']>(
    'Camera',
    [
      { value: 'broadcast', content: ['Broadcast'] },
      { value: 'close', content: ['Close'] },
      { value: 'high', content: ['High'] },
    ],
    start.camera,
    (value) => host.updateSettings({ camera: value }),
  );

  const el = h(
    'section',
    { class: 'screen', 'aria-label': 'Settings' },
    screenHead('Settings', onBack),
    ticket(
      [
        h('div', { class: 'field' }, h('label', { class: 'label', for: nameId }, 'Your name'), name),
        h(
          'div',
          { class: 'field' },
          h('div', { class: 'field-top' }, h('label', { class: 'label', for: volumeId }, 'Volume'), volumeText),
          volume,
        ),
        autoSwitch.el,
        quality.el,
        camera.el,
      ],
      [
        h('p', {}, 'Auto-switch moves you to the nearest useful player for loose balls and when you lose the ball.'),
        h('p', {}, 'Low graphics helps older laptops keep a steady frame rate.'),
        h('p', {}, 'Changes save as you make them, on this browser only.'),
        // The build writes this file, so the development server does not have it.
        import.meta.env.PROD &&
          h('a', { class: 'licences', href: './licenses.txt', target: '_blank', rel: 'noopener' }, 'Licences'),
      ],
      'ticket-settings',
    ),
  );

  return {
    el,
    back: onBack,
    shown: () => {
      const now = host.settings();
      name.value = now.playerName;
      volume.value = String(Math.round(now.volume * 100));
      showVolume();
      autoSwitch.set(now.autoSwitch ? 'on' : 'off');
      quality.set(now.quality);
      camera.set(now.camera);
    },
    hidden: saveName,
  };
}
