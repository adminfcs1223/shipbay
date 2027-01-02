const {chromium} = require('playwright');
const [work, frames, fps] = process.argv.slice(2);
(async () => {
  const b = await chromium.launch(), N = 4, n = +frames;
  await Promise.all([...Array(N).keys()].map(async w => {
    const p = await b.newPage({viewport: {width: 1080, height: 1920}});
    await p.goto('file://' + work + '/page.html');
    await p.evaluate(() => document.fonts.load('800 60px Archivo'));
    for (let i = w; i < n; i += N) {
      await p.evaluate(t => seek(t), i / +fps);
      await p.screenshot({path: `${work}/ov/${String(i).padStart(5, '0')}.png`, omitBackground: true});
    }
  }));
  await b.close();
})();
