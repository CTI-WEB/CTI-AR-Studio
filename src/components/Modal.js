import { createElement } from '@utils/dom';

export function Modal(options = {}) {
  const { title = '', content = null, actions = [], onClose = null } = options;

  // Overlay (fondo oscuro)
  const overlay = createElement('div', {
    classNames: ['modal-overlay'],
    events: {
      click: (e) => {
        if (e.target === overlay && onClose) onClose();
      }
    }
  }  );
	
  // Contenedor del modal
  const modalBox = createElement('div', {
    classNames: ['modal-box']
  });

  // Header del modal
  const header = createElement('div', {
    classNames: ['modal-header']
  });
  
  const titleEl = createElement('h2', {
    classNames: ['modal-title'],
    content: title
  });
  
  const closeBtn = createElement('button', {
    classNames: ['modal-close'],
    content: '✕',
    events: { click: () => { if (onClose) onClose(); } }
  });

  header.appendChild(titleEl);
  header.appendChild(closeBtn);
  modalBox.appendChild(header);

  // Contenido
  if (content) {
    const contentEl = createElement('div', {
      classNames: ['modal-content']
    });
    contentEl.appendChild(content);
    modalBox.appendChild(contentEl);
  }

  // Footer con acciones
  if (actions.length > 0) {
    const footer = createElement('div', {
      classNames: ['modal-footer']
    });
    actions.forEach(action => footer.appendChild(action));
    modalBox.appendChild(footer);
  }

  overlay.appendChild(modalBox);
  return overlay;
}