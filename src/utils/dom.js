export function createElement(tag, options = {}) {
  const el = document.createElement(tag);
  
  // CORRECCIÓN: Filtrar clases vacías para evitar el error de DOMTokenList
  if (options.classNames) {
    const validClasses = options.classNames.filter(c => c && typeof c === 'string' && c.trim() !== '');
    if (validClasses.length > 0) {
      el.classList.add(...validClasses);
    }
  }
  
  if (options.attributes) {
    Object.entries(options.attributes).forEach(([k, v]) => { 
      if (v != null) el.setAttribute(k, v); 
    });
  }
  
  if (options.content) {
    if (typeof options.content === 'string') el.textContent = options.content;
    else if (options.content instanceof Node) el.appendChild(options.content);
  }
  
  if (options.events) {
    Object.entries(options.events).forEach(([ev, fn]) => el.addEventListener(ev, fn));
  }
  
  return el;
}