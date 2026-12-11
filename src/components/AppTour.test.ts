import { describe, expect, it } from 'vitest';
import { WALKTHROUGH_FLOWS } from '../domain/sandboxManual';
import {
  canExecuteTourAction,
  chooseBestTourDock,
  getVisibleCatalogFlows,
  resolveStepSelectors,
  type RectLike,
} from './AppTour';

function makeRect(left: number, top: number, width: number, height: number): RectLike {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  };
}

describe('AppTour docking and safety helpers', () => {
  it('docks on the left when the active control is on the right side (desktop & tablet & 150% zoom)', () => {
    const paymentPanel = makeRect(720, 140, 520, 560);
    expect(chooseBestTourDock(paymentPanel, { width: 360, height: 310 }, { width: 1280, height: 800 })).toBe(
      'bottom-left',
    );

    const tabletRightPanel = makeRect(420, 140, 330, 580);
    expect(chooseBestTourDock(tabletRightPanel, { width: 360, height: 310 }, { width: 768, height: 1024 })).toBe(
      'bottom-left',
    );

    const zoom150RightPanel = makeRect(460, 110, 360, 380);
    expect(chooseBestTourDock(zoom150RightPanel, { width: 340, height: 280 }, { width: 853, height: 533 })).toBe(
      'bottom-left',
    );
  });

  it('docks on the right when the active control is on the left side', () => {
    const formLeft = makeRect(260, 120, 420, 520);
    expect(chooseBestTourDock(formLeft, { width: 360, height: 310 }, { width: 1280, height: 800 })).toBe(
      'bottom-right',
    );

    const bottomLeftCard = makeRect(24, 480, 420, 260);
    expect(chooseBestTourDock(bottomLeftCard, { width: 360, height: 310 }, { width: 1024, height: 768 })).toBe(
      'bottom-right',
    );
  });

  it('avoids bottom controls on mobile and adapts cleanly under 200% zoom', () => {
    const mobileBottomControl = makeRect(16, 520, 358, 220);
    expect(chooseBestTourDock(mobileBottomControl, { width: 360, height: 260 }, { width: 390, height: 844 })).toBe(
      'top-right',
    );

    const mobileTopControl = makeRect(16, 70, 358, 200);
    expect(chooseBestTourDock(mobileTopControl, { width: 360, height: 260 }, { width: 390, height: 844 })).toBe(
      'bottom-right',
    );

    const zoom200Target = makeRect(320, 40, 300, 300);
    const dock = chooseBestTourDock(zoom200Target, { width: 320, height: 260 }, { width: 640, height: 360 });
    expect(['bottom-right', 'bottom-left', 'top-left', 'top-right']).toContain(dock);
  });

  it('hides cross-role flows when operator cannot switch workspace mode', () => {
    const operatorPosCatalog = getVisibleCatalogFlows(WALKTHROUGH_FLOWS, 'pos', false);
    expect(operatorPosCatalog.generalFlow?.scope).toBe('pos');
    expect(operatorPosCatalog.otherViewFlows).toEqual([]);
    expect(operatorPosCatalog.sameViewFlows.every((f) => f.scope === 'pos' || f.scope === 'both')).toBe(true);

    const supervisorPosCatalog = getVisibleCatalogFlows(WALKTHROUGH_FLOWS, 'pos', true);
    expect(supervisorPosCatalog.generalFlow?.id).toBe('recorrido-general-pos');
    expect(supervisorPosCatalog.otherViewFlows.length).toBeGreaterThan(0);

    const adminCatalog = getVisibleCatalogFlows(WALKTHROUGH_FLOWS, 'admin', true);
    expect(adminCatalog.generalFlow?.id).toBe('recorrido-general-admin');
    expect(adminCatalog.otherViewFlows.some((f) => f.id === 'orden-completa')).toBe(true);
  });

  it('keeps flow titles concise and free of redundant numbering prefixes', () => {
    for (const flow of WALKTHROUGH_FLOWS) {
      expect(flow.title).not.toMatch(/^\d+\./);
      for (const step of flow.steps) {
        expect(step.title).not.toMatch(/^\d+\./);
      }
    }
  });

  it('never allows tour animations to execute outside practice mode or after abort', () => {
    expect(canExecuteTourAction(false, false)).toBe(false);
    expect(canExecuteTourAction(false, true)).toBe(false);
    expect(canExecuteTourAction(true, true)).toBe(false);
    expect(canExecuteTourAction(true, false)).toBe(true);
  });

  it('provides valid fallback selectors for every step including admin clientes step', () => {
    for (const flow of WALKTHROUGH_FLOWS) {
      for (const step of flow.steps) {
        expect(resolveStepSelectors(step, 'pos').length).toBeGreaterThan(0);
        expect(resolveStepSelectors(step, 'admin').length).toBeGreaterThan(0);
      }
    }

    const loyaltyFlow = WALKTHROUGH_FLOWS.find((f) => f.id === 'clientes-lealtad');
    const step3 = loyaltyFlow?.steps[2];
    expect(step3).toBeDefined();
    expect(resolveStepSelectors(step3!, 'admin')).toContain('[data-tour-page="clientes"]');
  });
});
