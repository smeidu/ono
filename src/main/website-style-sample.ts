/** Executed in the isolated world. Never reads text, inputs, links, cookies or storage. */
export const websiteStyleSample = `(() => {
  const samples = [], seen = new Set();
  const clean = value => /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(value);
  const roles = new Set(['main','navigation','banner','complementary','button','tab','tablist','tabpanel','dialog','menu','menuitem','list','listitem','row','cell','textbox','checkbox']);
  const selector = el => {
    const tag = el.localName;
    const classes = [...el.classList].filter(clean).slice(0, 3);
    if (classes.length) return tag + classes.map(c => '.' + CSS.escape(c)).join('');
    const role = el.getAttribute('role');
    if (roles.has(role)) return tag + '[role="' + role + '"]';
    if (el.parentElement && el.parentElement !== document.body) {
      const parent = el.parentElement;
      const parentClass = [...parent.classList].filter(clean)[0];
      if (parentClass) return parent.localName + '.' + CSS.escape(parentClass) + ' > ' + tag;
    }
    return tag;
  };
  const elements = document.querySelectorAll('html,body,header,nav,main,aside,section,article,div,a,button,input,textarea,select,table,tr,th,td,h1,h2,h3,p,span,[role]');
  for (let i = 0; i < Math.min(elements.length, 2500) && samples.length < 140; i++) {
    const el = elements[i], style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    let rule = selector(el);
    for (const attr of ['aria-selected','aria-pressed','aria-checked']) {
      const value = el.getAttribute(attr);
      if (value === 'true' || value === 'false') rule += '[' + attr + '="' + value + '"]';
    }
    const item = { selector: rule, color: style.color, background: style.backgroundColor, border: style.borderTopColor, fontWeight: style.fontWeight };
    const key = JSON.stringify(item);
    if (!seen.has(key)) { seen.add(key); samples.push(item); }
  }
  return { samples, note: 'Untrusted structural samples only. No page text or input values. Classes may be dynamic; prefer short reusable selectors. Sample covers the main document, not embedded frames or closed shadow roots.' };
})()`;
