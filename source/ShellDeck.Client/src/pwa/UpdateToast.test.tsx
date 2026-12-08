import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const updateServiceWorker = vi.fn(async () => {});
  const registrationUpdate = vi.fn(async () => {});
  let trigger: (() => void) | undefined;
  const options: { onRegisteredSW?: (url: string, registration?: ServiceWorkerRegistration) => void } = {};
  return {
    updateServiceWorker,
    registrationUpdate,
    options,
    trigger: () => trigger?.(),
    setTrigger: (fn: (() => void) | undefined) => { trigger = fn; },
  };
});

vi.mock('virtual:pwa-register/react', async () => {
  const { useEffect, useState } = await import('react');
  return {
    useRegisterSW: (useOptions: typeof mocks.options = {}) => {
      Object.assign(mocks.options, useOptions);
      const [needRefresh, setNeedRefresh] = useState(false);
      mocks.setTrigger(() => setNeedRefresh(true));
      useEffect(() => {
        mocks.options.onRegisteredSW?.('/sw.js', { update: mocks.registrationUpdate } as unknown as ServiceWorkerRegistration);
      }, []);
      return { needRefresh: [needRefresh, setNeedRefresh], offlineReady: [false, vi.fn()], updateServiceWorker: mocks.updateServiceWorker };
    },
  };
});

import { UpdateToast } from './UpdateToast';

describe('UpdateToast', () => {
  beforeEach(() => {
    mocks.setTrigger(undefined);
    mocks.options.onRegisteredSW = undefined;
    mocks.updateServiceWorker.mockClear();
    mocks.registrationUpdate.mockClear();
  });

  it('stays hidden until a new service worker is waiting', () => {
    render(<UpdateToast />);
    expect(screen.queryByText(/new version/i)).not.toBeInTheDocument();
  });

  it('shows a persistent toast when an update is found', () => {
    render(<UpdateToast />);
    act(() => mocks.trigger());
    expect(screen.getByText(/new version of ShellDeck/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });

  it('activates the waiting worker when Reload is clicked', () => {
    render(<UpdateToast />);
    act(() => mocks.trigger());
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(mocks.updateServiceWorker).toHaveBeenCalledWith(true);
  });

  it('hides for the rest of the session when dismissed', () => {
    render(<UpdateToast />);
    act(() => mocks.trigger());
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notice' }));
    expect(screen.queryByText(/new version/i)).not.toBeInTheDocument();
  });

  it('re-checks for a new worker hourly and when the tab becomes visible again', async () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      render(<UpdateToast />);
      expect(mocks.registrationUpdate).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60 * 1000); });
      expect(mocks.registrationUpdate).toHaveBeenCalledTimes(1);
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(mocks.registrationUpdate).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1000); });
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(mocks.registrationUpdate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the current worker when an update check fails', async () => {
    vi.useFakeTimers();
    try {
      mocks.registrationUpdate.mockRejectedValueOnce(new Error('offline'));
      render(<UpdateToast />);
      await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60 * 1000); });
      expect(mocks.registrationUpdate).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/new version/i)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
