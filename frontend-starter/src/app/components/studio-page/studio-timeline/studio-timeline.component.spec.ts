import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { Clip, Take } from '@/shared/utils/studio';
import { StudioTimelineComponent } from './studio-timeline.component';

const clip: Clip = { id: 'c1', takeId: 't1', start: 2, offset: 0, duration: 3 };
const take: Take = { id: 't1', channels: [new Float32Array(40)], sampleRate: 10, duration: 4, peaks: [] };

describe('StudioTimelineComponent', () => {
  let fixture: ComponentFixture<StudioTimelineComponent>;
  let events: { seek: number[]; select: (string | null)[]; changes: Clip[]; starts: number; ends: number };

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [StudioTimelineComponent] });
    fixture = TestBed.createComponent(StudioTimelineComponent);
    const ref = fixture.componentRef;
    ref.setInput('duration', 30);
    ref.setInput('pixelsPerSecond', 10);
    ref.setInput('clips', [clip, { ...clip, id: 'c2', start: 3 }]);
    ref.setInput('takes', new Map([['t1', take]]));
    events = { seek: [], select: [], changes: [], starts: 0, ends: 0 };
    const component = fixture.componentInstance;
    component.seek.subscribe((t) => events.seek.push(t));
    component.select.subscribe((id) => events.select.push(id));
    component.clipChange.subscribe((c) => events.changes.push(c));
    component.editStart.subscribe(() => events.starts++);
    component.editEnd.subscribe(() => events.ends++);
    fixture.detectChanges();
  });

  const el = () => fixture.nativeElement as HTMLElement;
  const clips = () => [...el().querySelectorAll('.clip')] as HTMLElement[];
  // jsdom ne fait pas de mise en page : la zone commence à x = 0.
  const pointer = (target: EventTarget, type: string, clientX: number) =>
    target.dispatchEvent(new MouseEvent(type, { clientX, button: 0, bubbles: true }));

  it('place les bandes selon le zoom, sur deux lignes si elles se chevauchent', () => {
    const [first, second] = clips();
    expect(first.style.left).toBe('20px');
    expect(first.style.width).toBe('30px');
    expect(first.style.top).toBe('4px');
    expect(second.style.top).toBe('68px');
    expect(el().querySelector('.area')!.getAttribute('style')).toContain('width: 300px');
  });

  it('gradue la règle selon le zoom', () => {
    const ticks = [...el().querySelectorAll('.tick')].map((t) => t.textContent?.trim());
    expect(ticks.slice(0, 3)).toEqual(['0:00', '0:10', '0:20']);
  });

  it('un clic sur la règle déplace la tête de lecture et désélectionne', () => {
    pointer(el().querySelector('.ruler')!, 'pointerdown', 75);
    expect(events.seek).toEqual([7.5]);
    expect(events.select).toEqual([null]);
    pointer(document, 'pointermove', 100);
    expect(events.seek).toEqual([7.5, 10]);
    pointer(document, 'pointerup', 100);
    pointer(document, 'pointermove', 150);
    expect(events.seek).toHaveLength(2);
  });

  it('un clic sur une bande la sélectionne sans la modifier', () => {
    pointer(clips()[0], 'pointerdown', 25);
    pointer(document, 'pointermove', 26);
    pointer(document, 'pointerup', 26);
    expect(events.select).toEqual(['c1']);
    expect(events.changes).toEqual([]);
    expect(events.starts).toBe(0);
  });

  it('glisser une bande la déplace', () => {
    pointer(clips()[0], 'pointerdown', 25);
    pointer(document, 'pointermove', 45);
    pointer(document, 'pointerup', 45);
    expect(events.starts).toBe(1);
    expect(events.changes.at(-1)).toEqual({ ...clip, start: 4 });
    expect(events.ends).toBe(1);
  });

  it('glisser les bords raccourcit la bande', () => {
    pointer(clips()[0].querySelector('.handle-start')!, 'pointerdown', 20);
    pointer(document, 'pointermove', 30);
    pointer(document, 'pointerup', 30);
    expect(events.changes.at(-1)).toEqual({ ...clip, start: 3, offset: 1, duration: 2 });

    pointer(clips()[0].querySelector('.handle-end')!, 'pointerdown', 50);
    pointer(document, 'pointermove', 80);
    pointer(document, 'pointerup', 80);
    // La prise dure 4 s : la bande ne peut pas dépasser sa fin.
    expect(events.changes.at(-1)).toEqual({ ...clip, duration: 4 });
  });

  it('affiche l’enregistrement en cours jusqu’à la tête de lecture', () => {
    fixture.componentRef.setInput('live', { start: 10, peaks: [0.5] });
    fixture.componentRef.setInput('position', 14);
    fixture.detectChanges();
    const live = el().querySelector('.clip.live') as HTMLElement;
    expect(live.style.left).toBe('100px');
    expect(live.style.width).toBe('40px');
    expect((el().querySelector('.playhead') as HTMLElement).style.transform).toBe('translateX(140px)');
  });
});
