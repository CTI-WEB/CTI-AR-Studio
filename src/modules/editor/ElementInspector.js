import { createElement } from '@utils/dom';
import { store } from '@core/Store';
import { editorActions } from './store/editorStore';

export function ElementInspector() {
  const container = createElement('div', {
    classNames: ['inspector-panel'],
    attributes: { style: 'width: 280px; background: var(--bg-secondary); border-left: 1px solid var(--border-primary); padding: var(--space-4); overflow-y: auto;' }
  });

  const title = createElement('h3', { content: 'Propiedades', attributes: { style: 'margin-bottom: var(--space-4); color: var(--text-primary);' } });
  container.appendChild(title);

  const contentDiv = createElement('div', { id: 'inspector-content' });
  container.appendChild(contentDiv);

  const renderControls = () => {
    const selectedId = store.get('selectedElementId');
    const elements = store.get('editorElements');
    const element = elements.find(el => el.id === selectedId);

    contentDiv.innerHTML = '';

    if (!element) {
      contentDiv.innerHTML = '<p style="color: var(--text-tertiary); text-align: center;">Selecciona un elemento para editar</p>';
      return;
    }

    const createInput = (label, value, onChange) => {
      const wrapper = createElement('div', { attributes: { style: 'margin-bottom: var(--space-3);' } });
      wrapper.appendChild(createElement('label', { content: label, attributes: { style: 'display: block; font-size: 0.875rem; color: var(--text-secondary); margin-bottom: 0.25rem;' } }));
      const input = createElement('input', {
        attributes: { type: 'number', step: '0.1', value: value, style: 'width: 100%; padding: 0.5rem; background: var(--bg-primary); border: 1px solid var(--border-primary); color: var(--text-primary); border-radius: var(--radius-md);' }
      });
      input.addEventListener('input', (e) => onChange(parseFloat(e.target.value)));
      wrapper.appendChild(input);
      return wrapper;
    };

    // Posición
    contentDiv.appendChild(createInput('Posición X', element.position.x, (val) => editorActions.updateElement(element.id, { position: { ...element.position, x: val } })));
    contentDiv.appendChild(createInput('Posición Y', element.position.y, (val) => editorActions.updateElement(element.id, { position: { ...element.position, y: val } })));
    contentDiv.appendChild(createInput('Posición Z', element.position.z, (val) => editorActions.updateElement(element.id, { position: { ...element.position, z: val } })));

    // Escala
    contentDiv.appendChild(createInput('Escala', element.scale.x, (val) => editorActions.updateElement(element.id, { scale: { x: val, y: val, z: val } })));

    // URL para Imagen/Video
    if (element.type === 'image' || element.type === 'video') {
      const urlWrapper = createElement('div', { attributes: { style: 'margin-bottom: var(--space-3);' } });
      urlWrapper.appendChild(createElement('label', { content: 'URL del Recurso', attributes: { style: 'display: block; font-size: 0.875rem; color: var(--text-secondary); margin-bottom: 0.25rem;' } }));
      const urlInput = createElement('input', {
        attributes: { type: 'text', value: element.src || '', placeholder: 'https://...', style: 'width: 100%; padding: 0.5rem; background: var(--bg-primary); border: 1px solid var(--border-primary); color: var(--text-primary); border-radius: var(--radius-md);' }
      });
      urlInput.addEventListener('input', (e) => editorActions.updateElement(element.id, { src: e.target.value }));
      urlWrapper.appendChild(urlInput);
      contentDiv.appendChild(urlWrapper);
    }

    // Botón Eliminar
    const deleteBtn = createElement('button', {
      content: 'Eliminar Elemento',
      classNames: ['btn', 'btn--outline', 'btn--sm'],
      attributes: { style: 'width: 100%; margin-top: var(--space-4); color: var(--color-error); border-color: var(--color-error);' },
      events: { click: () => editorActions.deleteElement(element.id) }
    });
    contentDiv.appendChild(deleteBtn);
  };

  store.subscribe('selectedElementId', renderControls);
  store.subscribe('editorElements', renderControls);
  
  renderControls();

  return container;
}