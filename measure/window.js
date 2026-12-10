export function installObservers() {
  const metrics = { shifts: [], long: [] };
  window.waterMetrics = metrics;
  performance.setResourceTimingBufferSize(2000);
  const readers = {
    'layout-shift'(row) {
      if (!row.hadRecentInput) metrics.shifts.push({ at: row.startTime, size: row.value });
    },
    longtask(row) { metrics.long.push({ at: row.startTime, duration: row.duration }); },
  };
  for (const [type, callback] of Object.entries(readers)) {
    if (PerformanceObserver.supportedEntryTypes.includes(type)) {
      new PerformanceObserver(collection => {
        collection.getEntries().forEach(callback);
      }).observe({ type, buffered: true });
    }
  }
}

export function sessionShift(shifts) {
  let earliest = -Infinity;
  let previous = -Infinity;
  let sum = 0;
  let largest = 0;
  for (const row of shifts.toSorted((a,b) => a.at - b.at)) {
    if (row.at - previous > 1000 || row.at - earliest > 5000) {
      earliest = row.at;
      sum = 0;
    }
    sum += row.size;
    previous = row.at;
    largest = Math.max(largest, sum);
  }
  return Number(largest.toFixed(5));
}

function bucket(entries, keep) {
  const runs = entries.filter(keep);
  return { body: runs.reduce((sum,row) => sum + row.body, 0), transfer: runs.reduce((sum,row) => sum + row.wire, 0), runs };
}

export function metrics(raw) {
  return {
    elapsed: raw.elapsed, cls: sessionShift(raw.shifts),
    long: raw.long.map(row => Math.round(row.duration)),
    overflow: raw.overflow,
    scripts: bucket(raw.entries, row => row.path.startsWith('/static/')),
    data: bucket(raw.entries, row => row.path.startsWith('/api/')),
    assets: bucket(raw.entries, row => !row.path.startsWith('/api/') && !row.path.startsWith('/static/')),
  };
}

export async function browserWindow(browser, compact) {
  const context = await browser.newContext({ viewport: compact ? { width: 390, height: 844 } :
    { width: 1360, height: 900 }, isMobile: compact, hasTouch: compact, deviceScaleFactor: 1, acceptDownloads: true });
  await context.addInitScript(installObservers);
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.clearBrowserCache');
  await cdp.send('Performance.enable');
  if (compact) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 70, downloadThroughput: 435000, uploadThroughput: 185000,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 3 });
  }
  const phases = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const failed = [];
  page.on('requestfailed', request => failed.push(request.url() + ' ' + request.failure()?.errorText));
  page.on('response', response => {
    if (response.status() >= 400) failed.push(response.status() + ' ' + response.url());
  });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  async function phase(name, perform, navigation = false) {
    const since = navigation ? 0 : await page.evaluate(() => {
      performance.clearResourceTimings();
      return performance.now();
    });
    let result;
    try {
      result = await perform();
    } catch (error) {
      const visible = await page.locator('main').innerText().catch(() => '');
      throw new Error(name + ' · ' + page.url() + '\n' + visible + '\n' + [...errors, ...failed].join('\n'), { cause: error });
    }
    const raw = await page.evaluate(async start => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      return {
        elapsed: Math.round(performance.now() - start),
        overflow: document.documentElement.scrollWidth > innerWidth,
        entries: performance.getEntriesByType('resource').map(row => ({
          path: new URL(row.name).pathname, start: Math.round(row.startTime), end: Math.round(row.responseEnd),
          body: row.encodedBodySize, wire: row.transferSize,
        })),
        shifts: window.waterMetrics.shifts.filter(row => row.at >= start),
        long: window.waterMetrics.long.filter(row => row.at >= start),
      };
    }, since);
    phases.push({ name, ...metrics(raw) });
    return result;
  }

  async function report() {
    const profile = await page.coverage.stopJSCoverage();
    const runtime = await cdp.send('Performance.getMetrics');
    return {
      error: errors, phases,
      coverage: profile.filter(row => new URL(row.url).pathname.startsWith('/static/')).map(row => ({
        path: new URL(row.url).pathname, functions: row.functions.length,
        used: row.functions.filter(fn => fn.ranges[0]?.count).length,
      })),
      runtime: runtime.metrics.filter(row => /^(ScriptDuration|TaskDuration|LayoutDuration|JSHeapUsedSize)$/.test(row.name)),
    };
  }
  return { page, phase, report, offline: value => context.setOffline(value), close: () => context.close() };
}
