import { describe, expect, it, vi } from 'vitest';
import { parseKoelnmesse, parseLinuxFoundation, startEventFeedRefresh, uniqueEventArtwork } from './events.js';

const snapshots = vi.hoisted(() => ({ findUnique: vi.fn(), upsert: vi.fn() }));
vi.mock('./db.js', () => ({ db: { eventFeedSnapshot: snapshots } }));

describe('organizer event feeds', () => {
  it('keeps the organizer’s dates and registration link and skips cancelled events', () => {
    const item = {
      '@type': 'Event',
      name: 'Example Virtual Forum',
      url: 'https://events.linuxfoundation.org/example-forum/',
      startDate: '2027-03-01',
      endDate: '2027-03-02',
      eventStatus: 'https://schema.org/EventScheduled',
      image: ['https://events.linuxfoundation.org/wp-content/uploads/2027/forum.png'],
      location: [{
        '@type': 'VirtualLocation',
        url: 'https://register.linuxfoundation.org/example-forum',
      }],
    };
    const list = {
      '@type': 'ItemList',
      itemListElement: [
        { item },
        { item: { ...item, name: 'Cancelled forum', eventStatus: 'https://schema.org/EventCancelled' } },
        { item: { ...item, name: 'Unsafe link', url: 'javascript:alert(1)' } },
      ],
    };
    const events = parseLinuxFoundation(`<script type="application/ld+json">${JSON.stringify(list)}</script>`);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      title: item.name,
      startDate: item.startDate,
      endDate: item.endDate,
      location: 'Online',
      registrationUrl: item.location[0].url,
      artwork: { kind: 'banner', url: item.image[0] },
    });
  });

  it('keeps confirmed cross-month trade fairs, skipping malformed and month-only entries', () => {
    const fair = (date: string, link: string) => `
      <div class="item" data-begin-date="2027-01-30 00:00:00">
        <strong class="sort_fairname">Sample Trade Fair</strong>
        <strong class="inner_branche">Health</strong>
        <span class="date">${date}</span>
        <div class="img_holder"><img src="https://media-km.koelnmesse.io/uploads/messelogos/100px/fair.png"></div>
        <a title="Info" href="${link}">Organizer</a>
      </div>`;
    const events = parseKoelnmesse(`<div class="exh_holder">
      ${fair('30.01. - 01.02.2027, Cologne', 'https://www.koelnmesse.com/current-dates/')}
      ${fair('30.01. - 01.02.2027, Cologne', 'invalid-url')}
      ${fair('January 2027, Cologne', 'https://www.koelnmesse.com/current-dates/')}
    </div>`);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      industry: 'Health', startDate: '2027-01-30', endDate: '2027-02-01',
      location: 'Cologne, Germany',
      artwork: { kind: 'logo', url: 'https://media-km.koelnmesse.io/uploads/messelogos/100px/fair.png' },
    });
  });

  it('displays a shared organizer banner only once, including size variants', () => {
    const item = {
      '@type': 'Event',
      name: 'Sample forum',
      url: 'https://events.linuxfoundation.org/sample-forum/',
      startDate: '2027-03-01',
      image: 'https://events.linuxfoundation.org/wp-content/uploads/2027/forum.png',
    };
    const list = {
      '@type': 'ItemList',
      itemListElement: [
        { item },
        { item: { ...item, name: 'Related conference', image: item.image.replace('.png', '-600x400.png') } },
        { item: { ...item, name: 'Unsupported artwork', image: 'https://register.linuxfoundation.org/private.png' } },
      ],
    };
    const events = uniqueEventArtwork(parseLinuxFoundation(`<script type="application/ld+json">${JSON.stringify(list)}</script>`));
    expect(events.map((event) => event.artwork?.url ?? null)).toEqual([item.image, null, null]);
  });

  it('refreshes soon after a snapshot becomes stale even if a check just missed it', async () => {
    vi.useFakeTimers();
    const firstCheck = new Date('2026-12-01T00:00:00Z');
    vi.setSystemTime(firstCheck);
    const recent = { fetchedAt: new Date(firstCheck.getTime() + 1500), events: [{ artwork: null }] };
    snapshots.findUnique.mockResolvedValue(recent);
    const linuxListing = {
      '@type': 'ItemList',
      itemListElement: [{
        item: {
          '@type': 'Event', name: 'New summit', startDate: '2027-03-01',
          url: 'https://events.linuxfoundation.org/example-summit/',
        },
      }],
    };
    const tradeFair = `<div class="exh_holder"><div class="item" data-begin-date="2027-01-30">
      <strong class="sort_fairname">New trade fair</strong><span class="date">30.01.2027, Cologne</span>
      <a title="Info" href="https://www.koelnmesse.com/current-dates/">Organizer</a>
      </div></div>`;
    const fetchFixture = vi.fn(async (url: string) => new Response(url.includes('linuxfoundation')
      ? `<script type="application/ld+json">${JSON.stringify(linuxListing)}</script>`
      : tradeFair));
    vi.stubGlobal('fetch', fetchFixture);
    const stop = startEventFeedRefresh();
    try {
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
      expect(fetchFixture).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
      expect(fetchFixture).toHaveBeenCalledTimes(2);
      expect(snapshots.upsert).toHaveBeenCalledWith(expect.objectContaining({
        where: { source: 'linux-foundation' },
        update: expect.objectContaining({ events: [expect.objectContaining({ title: 'New summit' })] }),
      }));
    } finally {
      stop();
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetAllMocks();
    }
  });
});
