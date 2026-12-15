import { createElement } from '@utils/dom';
export function View(options = {}) {
  const { title = '', description = '', content = null, actions = [] } = options;
  const view = createElement('div', { classNames: ['view'] });
  const header = createElement('div', { classNames: ['view__header'] });
  const headerContent = createElement('div');
  if (title) headerContent.appendChild(createElement('h1', { classNames: ['view__title'], content: title }));
  if (description) headerContent.appendChild(createElement('p', { classNames: ['view__description'], content: description }));
  header.appendChild(headerContent);
  if (actions.length) {
    const actionsEl = createElement('div', { classNames: ['view__actions'] });
    actions.forEach(a => actionsEl.appendChild(a));
    header.appendChild(actionsEl);
  }
  view.appendChild(header);
  if (content) {
    const contentEl = createElement('div', { classNames: ['view__content'] });
    contentEl.appendChild(content);
    view.appendChild(contentEl);
  }
  return view;
}