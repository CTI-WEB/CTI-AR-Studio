import { createElement } from '@utils/dom';
import { Button } from '@components/Button';
import { store } from '@core/Store';
import { onViewCleanup } from '@core/lifecycle';
import {
  editorActions,
  getProjectIdFromUrl,
  clampTargetReferenceOpacity,
  saveProject
} from './store/editorStore';
import { uploadAssetFile } from '@core/database';
import {
  applyCssEffectNativeAnimation,
  hasNativeCssEffect
} from '@utils/arAnimations';
import {
  CSS_EFFECT_OPTIONS,
  DEFAULT_ANIMATION_TO,
  ANIMATION_TYPE_OPTIONS,
  normalizeAnimation,
  createDefaultAnimation
} from '@utils/animationConfig';
import {
  VIDEO_CROP_MAX_TOTAL,
  VIDEO_MASK_OPTIONS,
  normalizeVideoCrop,
  normalizeVideoMask
} from '@utils/videoMasks';
import {
  TEXT_FONT_GROUPS,
  normalizeTextFont,
  getTextFontFamily
} from '@utils/textFonts';

const TYPE_LABELS = {
  box: 'Cubo',
  text: 'Texto',
  image: 'Imagen',
  video: 'Video',
  lottie: 'Lottie',
  'model-3d': 'Modelo 3D'
};

// Indicador visual por tipo junto al nombre del elemento en la lista.
const TYPE_ICONS = {
  box: '📦',
  text: '📝',
  image: '🖼️',
  video: '📹',
  lottie: '✨',
  'model-3d': '🧊'
};

// Icono SVG de una máscara predefinida (mismo trazado que usa el alphaMap).
const createMaskIcon = (pathData) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathData);
  path.setAttribute('fill', 'currentColor');
  svg.appendChild(path);
  return svg;
};

export function ElementInspector() {
  const container = createElement('div', {
    classNames: ['inspector-panel'],
    attributes: { id: 'editor-inspector-panel' }
  });

  container.appendChild(createElement('h3', {
    content: 'Propiedades'
  }));

  // Lista permanente de elementos: siempre en la parte superior del inspector,
  // antes de cualquier propiedad específica del elemento seleccionado.
  const listContainer = createElement('div', { classNames: ['inspector-list'] });
  container.appendChild(listContainer);

  // Interruptor de Modo Preview (mismo estado que el botón de la toolbar)
  const previewRow = createElement('label', {
    classNames: ['inspector-checkbox', 'inspector-preview-toggle']
  });
  const previewToggle = createElement('input', {
    attributes: { type: 'checkbox', 'aria-label': 'Activar Modo Preview' }
  });
  previewToggle.checked = Boolean(store.get('isPreviewMode'));
  previewRow.append(
    previewToggle,
    createElement('span', { content: 'Modo Preview (sin target)' })
  );

  const previewHint = createElement('p', {
    classNames: ['inspector-hint'],
    content: 'Espacio libre con ejes XYZ: edita sin apuntar al target. Arrastra en la escena para rotar la vista.'
  });
  previewHint.style.display = previewToggle.checked ? '' : 'none';

  previewToggle.addEventListener('change', () => {
    editorActions.setPreviewMode(previewToggle.checked);
  });

  container.append(previewRow, previewHint);

  // Referencia visual del target en Modo Preview (plano 2D inamovible)
  const referenceRow = createElement('label', {
    classNames: ['inspector-checkbox', 'inspector-reference-toggle']
  });
  const referenceToggle = createElement('input', {
    attributes: { type: 'checkbox', 'aria-label': 'Mostrar Referencia de Target' }
  });
  referenceToggle.checked = store.get('showTargetReference') !== false;
  referenceRow.append(
    referenceToggle,
    createElement('span', { content: 'Mostrar Referencia de Target' })
  );
  referenceToggle.addEventListener('change', () => {
    editorActions.setShowTargetReference(referenceToggle.checked);
  });
  const referenceHint = createElement('p', {
    classNames: ['inspector-hint'],
    content: 'Plano 2D con la imagen del target en el origen. Solo guía visual en Modo Preview: no se puede seleccionar ni mover.'
  });

  // Slider de opacidad del plano de referencia (0 = transparente, 1 = opaco).
  const formatOpacity = (value) => clampTargetReferenceOpacity(value).toFixed(2);
  const referenceOpacityField = createElement('div', {
    classNames: ['inspector-field', 'inspector-reference-opacity']
  });
  const referenceOpacityHeader = createElement('div', {
    classNames: ['inspector-reference-opacity__head']
  });
  const referenceOpacityLabel = createElement('label', {
    attributes: { for: 'target-reference-opacity' },
    content: 'Opacidad de Referencia'
  });
  const referenceOpacityValue = createElement('span', {
    classNames: ['inspector-reference-opacity__value'],
    attributes: { 'aria-hidden': 'true' }
  });
  const referenceOpacityInput = createElement('input', {
    attributes: {
      id: 'target-reference-opacity',
      type: 'range',
      min: '0',
      max: '1',
      step: '0.01',
      'aria-label': 'Opacidad de Referencia'
    }
  });
  const initialOpacity = clampTargetReferenceOpacity(store.get('targetReferenceOpacity'));
  referenceOpacityInput.value = String(initialOpacity);
  referenceOpacityValue.textContent = formatOpacity(initialOpacity);

  referenceOpacityInput.addEventListener('input', () => {
    const opacity = clampTargetReferenceOpacity(referenceOpacityInput.value);
    referenceOpacityValue.textContent = formatOpacity(opacity);
    editorActions.setTargetReferenceOpacity(opacity);
  });

  referenceOpacityHeader.append(referenceOpacityLabel, referenceOpacityValue);
  referenceOpacityField.append(referenceOpacityHeader, referenceOpacityInput);
  container.append(referenceRow, referenceOpacityField, referenceHint);

  const contentDiv = createElement('div', {
    attributes: { id: 'inspector-content' }
  });
  container.appendChild(contentDiv);

  const getElements = () => store.get('editorElements') || [];

  const getSelectedElement = () => {
    const selectedId = store.get('selectedElementId');
    return getElements().find(el => String(el.id) === String(selectedId)) || null;
  };

  const elementLabel = (el) => {
    if (el.type === 'text') return el.value ? `Texto: ${el.value}` : 'Texto';
    if (el.type === 'lottie') {
      if (!el.src) return 'Lottie';
      const fileName = String(el.src).split('/').pop().split('?')[0];
      try {
        return `Lottie: ${decodeURIComponent(fileName)}`;
      } catch (error) {
        return `Lottie: ${fileName}`;
      }
    }
    if (el.type === 'model-3d') {
      if (!el.src) return 'Modelo 3D';
      const fileName = String(el.src).split('/').pop().split('?')[0];
      try {
        return `Modelo 3D: ${decodeURIComponent(fileName)}`;
      } catch (error) {
        return `Modelo 3D: ${fileName}`;
      }
    }
    return TYPE_LABELS[el.type] || el.type;
  };

  const getSourceAspect = (el) => {
    const asset = document.getElementById(`asset-${el.id}`);
    if (asset) {
      const width = asset.videoWidth || asset.naturalWidth;
      const height = asset.videoHeight || asset.naturalHeight;
      if (width && height) return width / height;
    }
    const fallbackWidth = Number(el.width) || 1;
    const fallbackHeight = Number(el.height) || 1;
    return fallbackWidth / fallbackHeight;
  };

  // Miniatura del elemento para la lista (imagen, primer frame o color)
  const createThumb = (el) => {
    if (el.type === 'image') {
      const img = createElement('img', {
        classNames: ['inspector-thumb'],
        attributes: { src: el.src || '', alt: '', loading: 'lazy' }
      });
      img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
      return img;
    }

    if (el.type === 'video') {
      const video = createElement('video', {
        classNames: ['inspector-thumb'],
        attributes: {
          src: el.src || '',
          muted: '',
          playsinline: '',
          preload: 'metadata'
        }
      });
      video.muted = true;
      video.addEventListener('loadedmetadata', () => {
        try { video.currentTime = 0.1; } catch (error) { /* noop */ }
      });
      return video;
    }

    if (el.type === 'lottie') {
      return createElement('span', {
        classNames: ['inspector-thumb', 'inspector-thumb--lottie'],
        content: '◆',
        attributes: { title: 'Animación Lottie' }
      });
    }

    if (el.type === 'model-3d') {
      return createElement('span', {
        classNames: ['inspector-thumb', 'inspector-thumb--model'],
        content: '3D',
        attributes: { title: 'Modelo 3D (.glb/.gltf)' }
      });
    }

    if (el.type === 'box') {
      return createElement('span', {
        classNames: ['inspector-thumb', 'inspector-thumb--box'],
        attributes: { style: `background: ${el.color || '#FF0000'}` }
      });
    }

    return createElement('span', {
      classNames: ['inspector-thumb', 'inspector-thumb--text'],
      content: 'T'
    });
  };

  let lastListSignature = null;
  let syncTransformInputs = null;

  const renderList = () => {
    const elements = getElements();
    const selectedId = store.get('selectedElementId');

    // Evita reconstruir la lista (y recargar miniaturas) si nada visible cambió
    const signature = JSON.stringify(elements.map(el => [
      String(el.id),
      el.type,
      el.value || '',
      el.src || '',
      el.color || '',
      String(el.id) === String(selectedId)
    ]));
    if (signature === lastListSignature) return;
    lastListSignature = signature;

    listContainer.innerHTML = '';

    listContainer.appendChild(createElement('div', {
      classNames: ['inspector-list__label'],
      content: `Elementos (${elements.length})`
    }));

    if (!elements.length) {
      listContainer.appendChild(createElement('p', {
        classNames: ['inspector-list__empty'],
        content: 'La escena está vacía.'
      }));
      return;
    }

    elements.forEach(el => {
      const row = createElement('div', { classNames: ['inspector-item-row'] });

      const isActive = String(el.id) === String(selectedId);
      const item = createElement('button', {
        classNames: ['inspector-item', isActive ? 'is-active' : ''],
        attributes: {
          type: 'button',
          'data-element-id': String(el.id),
          'data-element-type': el.type,
          'aria-pressed': isActive ? 'true' : 'false',
          title: `Seleccionar ${elementLabel(el)}`
        }
      });

      item.appendChild(createThumb(el));
      item.appendChild(createElement('span', {
        classNames: ['inspector-item__icon'],
        content: TYPE_ICONS[el.type] || '🔹',
        attributes: { 'aria-hidden': 'true' }
      }));
      item.appendChild(createElement('span', {
        classNames: ['inspector-item__label'],
        content: elementLabel(el)
      }));
      item.appendChild(createElement('span', {
        classNames: ['inspector-item__type'],
        content: TYPE_LABELS[el.type] || el.type
      }));

      item.addEventListener('click', () => editorActions.selectElement(el.id));

      // Botón de borrado siempre visible en la propia fila
      const removeBtn = createElement('button', {
        classNames: ['inspector-item__delete'],
        attributes: {
          type: 'button',
          title: 'Eliminar elemento',
          'aria-label': `Eliminar ${elementLabel(el)}`
        },
        content: '×'
      });
      removeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        editorActions.deleteElement(el.id);
      });

      row.append(item, removeBtn);
      listContainer.appendChild(row);
    });
  };

  const renderControls = () => {
    renderList();
    contentDiv.innerHTML = '';
    syncTransformInputs = null;

    const element = getSelectedElement();

    if (!element) {
      contentDiv.appendChild(createElement('p', {
        content: 'Selecciona un elemento de la lista o toca un objeto en la escena para editarlo.',
        attributes: {
          style: 'color: var(--text-tertiary); text-align: center; font-size: var(--font-size-sm); line-height: 1.5;'
        }
      }));
      return;
    }

    // Leer siempre la versión más reciente del store para no pisar cambios
    const getElement = () => getElements().find(el => String(el.id) === String(element.id)) || element;

    const createSection = (title) => {
      const section = createElement('div', { classNames: ['inspector-section'] });
      section.appendChild(createElement('div', {
        classNames: ['inspector-section__title'],
        content: title
      }));
      return section;
    };

    const createNumberField = (label, value, onCommit, options = {}) => {
      const wrapper = createElement('div', { classNames: ['inspector-field'] });
      wrapper.appendChild(createElement('label', { content: label }));

      const input = createElement('input', {
        attributes: {
          type: 'number',
          inputmode: 'decimal',
          enterkeyhint: 'done',
          autocomplete: 'off',
          step: options.step ?? '0.1',
          value: Number.isFinite(Number(value)) ? Number(value) : 0
        }
      });

      if (options.min !== undefined) input.setAttribute('min', options.min);
      if (options.max !== undefined) input.setAttribute('max', options.max);

      // 'change' en lugar de 'input' para no re-renderizar mientras se escribe
      input.addEventListener('change', () => {
        const parsed = parseFloat(input.value);
        if (Number.isFinite(parsed)) onCommit(parsed);
      });

      wrapper.appendChild(input);
      return { wrapper, input };
    };

    const vecInputs = {};

    const addVec3Section = (title, field) => {
      const section = createSection(title);
      section.classList.add('inspector-section--transform', `inspector-section--${field}`);
      const row = createElement('div', { classNames: ['inspector-row', 'inspector-row--vec3'] });

      ['x', 'y', 'z'].forEach(axis => {
        const current = getElement();
        const vec = current[field] || { x: 0, y: 0, z: 0 };

        const { wrapper, input } = createNumberField(axis.toUpperCase(), vec[axis] ?? 0, (value) => {
          const now = getElement();
          const currentVec = now[field] || { x: 0, y: 0, z: 0 };
          editorActions.updateElement(now.id, {
            [field]: { ...currentVec, [axis]: value }
          });
        });

        vecInputs[`${field}.${axis}`] = input;
        row.appendChild(wrapper);
      });

      section.appendChild(row);
      contentDiv.appendChild(section);
    };

    addVec3Section('Posición', 'position');
    addVec3Section('Rotación', 'rotation');
    addVec3Section('Escala', 'scale');

    // Refleja en los inputs los cambios hechos con el gizmo 3D sin reconstruir
    // el inspector (no se pisa el campo mientras el usuario escribe).
    syncTransformInputs = () => {
      const current = getSelectedElement();
      if (!current) return;

      Object.entries(vecInputs).forEach(([key, input]) => {
        if (document.activeElement === input) return;

        const [field, axis] = key.split('.');
        const vec = current[field];
        const raw = vec ? Number(vec[axis]) : 0;
        const value = Number.isFinite(raw) ? Math.round(raw * 1000) / 1000 : 0;
        const shown = parseFloat(input.value);

        if (!Number.isFinite(shown) || Math.abs(shown - value) > 1e-9) {
          input.value = String(value);
        }
      });
    };

    if (element.type === 'image' || element.type === 'video') {
      const section = createSection('Tamaño y recorte');
      let lockAspect = element.lockAspect !== false;
      let widthField;
      let heightField;

      const commitSize = (field, value) => {
        if (!(value > 0)) return;

        const now = getElement();
        const currentAspect = getSourceAspect(now);
        const next = { [field]: value };

        if (lockAspect && currentAspect > 0) {
          if (field === 'width') next.height = value / currentAspect;
          else next.width = value * currentAspect;
        }

        editorActions.updateElement(now.id, next);

        if (widthField) {
          widthField.input.value = Number(next.width ?? now.width ?? 0).toFixed(2);
        }
        if (heightField) {
          heightField.input.value = Number(next.height ?? now.height ?? 0).toFixed(2);
        }
      };

      const sizeRow = createElement('div', { classNames: ['inspector-row', 'inspector-row--2'] });
      widthField = createNumberField('Ancho', element.width ?? 1.6, (v) => commitSize('width', v), { step: '0.05', min: 0.01 });
      heightField = createNumberField('Alto', element.height ?? 0.9, (v) => commitSize('height', v), { step: '0.05', min: 0.01 });
      sizeRow.append(widthField.wrapper, heightField.wrapper);
      section.appendChild(sizeRow);

      const lockRow = createElement('label', { classNames: ['inspector-checkbox'] });
      const lockInput = createElement('input', { attributes: { type: 'checkbox' } });
      lockInput.checked = lockAspect;
      lockInput.addEventListener('change', () => {
        lockAspect = lockInput.checked;
        editorActions.updateElement(element.id, { lockAspect });
      });
      lockRow.append(lockInput, createElement('span', { content: 'Mantener proporción original' }));
      section.appendChild(lockRow);

      section.appendChild(Button({
        variant: 'outline',
        size: 'sm',
        label: 'Tamaño original',
        className: 'inspector-button',
        onClick: () => {
          const now = getElement();
          const currentAspect = getSourceAspect(now);
          const width = Number(now.width) || 1.6;
          const height = width / currentAspect;

          editorActions.updateElement(now.id, { width, height, lockAspect: true });

          if (widthField) widthField.input.value = width.toFixed(2);
          if (heightField) heightField.input.value = height.toFixed(2);
          lockInput.checked = true;
          lockAspect = true;
        }
      }));

      const fitField = createElement('div', { classNames: ['inspector-field'] });
      fitField.appendChild(createElement('label', { content: 'Modo de ajuste' }));

      if (element.type === 'video') {
        // Pure Crop / Cover Mode: el video siempre cubre el plano sin deformarse.
        fitField.appendChild(createElement('p', {
          classNames: ['inspector-hint', 'video-fit-mode'],
          content: 'Cubrir (cover) · mantiene siempre la proporción original. El video nunca se estira.'
        }));
      } else {
        const fitSelect = createElement('select');
        [
          ['stretch', 'Estirar a la geometría'],
          ['cover', 'Recortar (cover)']
        ].forEach(([value, label]) => {
          fitSelect.appendChild(createElement('option', {
            attributes: { value },
            content: label
          }));
        });
        fitSelect.value = element.fitMode || 'stretch';
        fitSelect.addEventListener('change', () => {
          editorActions.updateElement(element.id, { fitMode: fitSelect.value });
        });
        fitField.appendChild(fitSelect);
      }
      section.appendChild(fitField);

      const cropField = createElement('div', { classNames: ['inspector-field'] });
      const cropLabel = createElement('label', {
        content: `Zoom de recorte${element.type === 'video' ? ' (uniforme)' : ''}: ${(Number(element.cropZoom) || 1).toFixed(2)}x`
      });
      const cropRange = createElement('input', {
        attributes: {
          type: 'range',
          min: '1',
          max: '3',
          step: '0.05',
          value: Number(element.cropZoom) || 1
        }
      });
      cropRange.addEventListener('input', () => {
        const zoom = parseFloat(cropRange.value) || 1;
        cropLabel.textContent = `Zoom de recorte${element.type === 'video' ? ' (uniforme)' : ''}: ${zoom.toFixed(2)}x`;
        editorActions.updateElement(element.id, { cropZoom: zoom });
      });
      cropField.append(cropLabel, cropRange);
      section.appendChild(cropField);

      contentDiv.appendChild(section);

      // ---------------------------------------------------------------------
      // Máscara de Video (solo elementos de tipo video)
      // ---------------------------------------------------------------------
      if (element.type === 'video') {
        const maskSection = createSection('Máscara de Video');

        maskSection.appendChild(createElement('p', {
          classNames: ['inspector-hint', 'video-mask-hint'],
          content: 'Elige una forma para la ventana del video o recorta manualmente cada borde. Se aplica en la textura WebGL del Editor y del Player (sin clip-path).'
        }));

        // Opción A: máscaras predefinidas SVG
        const maskField = createElement('div', { classNames: ['inspector-field', 'video-mask-field'] });
        maskField.appendChild(createElement('label', { content: 'Forma de la máscara' }));

        const maskSelector = createElement('div', {
          classNames: ['video-mask-selector'],
          attributes: { role: 'group', 'aria-label': 'Forma de la máscara de video' }
        });

        let currentMask = normalizeVideoMask(element.mask);
        const maskButtons = new Map();

        const syncMaskButtons = () => {
          maskButtons.forEach((button, value) => {
            const active = value === currentMask;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
        };

        VIDEO_MASK_OPTIONS.forEach((option) => {
          const button = createElement('button', {
            classNames: ['video-mask-option'],
            attributes: {
              type: 'button',
              'data-mask': option.value,
              'aria-pressed': 'false',
              title: `Máscara ${option.label}`
            }
          });
          button.append(
            createMaskIcon(option.path),
            createElement('span', {
              classNames: ['video-mask-option__label'],
              content: option.label
            })
          );
          button.addEventListener('click', () => {
            currentMask = option.value;
            syncMaskButtons();
            editorActions.updateElement(element.id, { mask: option.value });
          });
          maskButtons.set(option.value, button);
          maskSelector.appendChild(button);
        });

        syncMaskButtons();
        maskField.appendChild(maskSelector);
        maskSection.appendChild(maskField);

        // Opción B: recorte manual con cuatro sliders 0..1
        const cropControlsWrap = createElement('div', { classNames: ['video-crop-controls'] });
        cropControlsWrap.appendChild(createElement('span', {
          classNames: ['video-crop-controls__title'],
          content: 'Recorte manual (fracción 0–1)'
        }));

        const CROP_ROWS = [
          { key: 'top', label: 'Superior (Top)' },
          { key: 'bottom', label: 'Inferior (Bottom)' },
          { key: 'left', label: 'Izquierdo (Left)' },
          { key: 'right', label: 'Derecho (Right)' }
        ];

        const OPPOSITE_CROP = {
          top: 'bottom',
          bottom: 'top',
          left: 'right',
          right: 'left'
        };
        // Redondeo a centésimas hacia abajo para no superar nunca el máximo.
        const floorCropStep = (value) => Math.floor(value * 100 + 1e-6) / 100;
        const getCropMax = (key) => Math.max(
          0,
          floorCropStep(VIDEO_CROP_MAX_TOTAL - currentCrop[OPPOSITE_CROP[key]])
        );

        let currentCrop = normalizeVideoCrop(element);
        const cropControls = {};

        const syncCropControls = () => {
          CROP_ROWS.forEach(({ key }) => {
            const control = cropControls[key];
            if (!control) return;

            // El máximo de cada borde depende del borde opuesto: Top + Bottom
            // (y Left + Right) nunca pueden superar VIDEO_CROP_MAX_TOTAL.
            const max = getCropMax(key);
            const value = Math.min(currentCrop[key], max);
            currentCrop[key] = value;

            control.input.max = max.toFixed(2);
            control.input.value = String(value);
            control.input.title = `Máximo ${max.toFixed(2)} (la suma con ${OPPOSITE_CROP[key]} no puede superar ${VIDEO_CROP_MAX_TOTAL})`;
            control.value.textContent = `${value.toFixed(2)} (${Math.round(value * 100)}%)`;
          });
        };

        CROP_ROWS.forEach(({ key, label }) => {
          const id = `video-crop-${key}`;
          const row = createElement('div', { classNames: ['video-crop-control'] });
          const head = createElement('div', { classNames: ['video-crop-control__head'] });
          const labelEl = createElement('label', {
            attributes: { for: id },
            content: label
          });
          const valueEl = createElement('span', {
            classNames: ['video-crop-control__value'],
            attributes: { 'aria-hidden': 'true' }
          });
          head.append(labelEl, valueEl);

          const input = createElement('input', {
            classNames: ['video-crop-range'],
            attributes: {
              id,
              type: 'range',
              min: '0',
              max: '1',
              step: '0.01',
              'aria-label': `Recorte ${label}`,
              'data-crop': key
            }
          });

          cropControls[key] = { input, value: valueEl };

          input.addEventListener('input', () => {
            const requestedValue = parseFloat(input.value);
            const requested = {
              ...currentCrop,
              [key]: Math.min(
                Number.isFinite(requestedValue) ? requestedValue : 0,
                getCropMax(key)
              )
            };
            currentCrop = normalizeVideoCrop(requested);
            syncCropControls();
            editorActions.updateElement(element.id, {
              cropTop: currentCrop.top,
              cropBottom: currentCrop.bottom,
              cropLeft: currentCrop.left,
              cropRight: currentCrop.right
            });
          });

          row.append(head, input);
          cropControlsWrap.appendChild(row);
        });

        syncCropControls();
        maskSection.appendChild(cropControlsWrap);

        maskSection.appendChild(createElement('p', {
          classNames: ['inspector-hint'],
          content: '0 = sin recorte; 1 = oculta todo ese borde. El máximo de cada slider se limita según el borde opuesto: Top + Bottom (o Left + Right) nunca superan 0.98. El video mantiene siempre su proporción: el recorte hace zoom uniforme y paneo sobre el encuadre “cover”, sin estirarlo.'
        }));

        maskSection.appendChild(Button({
          variant: 'outline',
          size: 'sm',
          label: 'Restablecer máscara y recorte',
          className: 'inspector-button video-mask-reset',
          onClick: () => {
            currentMask = 'square';
            currentCrop = { top: 0, bottom: 0, left: 0, right: 0 };
            syncMaskButtons();
            syncCropControls();
            editorActions.updateElement(element.id, {
              mask: 'square',
              cropTop: 0,
              cropBottom: 0,
              cropLeft: 0,
              cropRight: 0
            });
          }
        }));

        contentDiv.appendChild(maskSection);
      }

      const resourceSection = createSection('Recurso');

      // Vista previa del recurso actual
      const previewWrap = createElement('div', { classNames: ['inspector-preview-wrap'] });
      const preview = element.type === 'video'
        ? createElement('video', {
          classNames: ['inspector-preview'],
          attributes: {
            src: element.src || '',
            muted: '',
            playsinline: '',
            preload: 'metadata',
            controls: ''
          }
        })
        : createElement('img', {
          classNames: ['inspector-preview'],
          attributes: { src: element.src || '', alt: '' }
        });

      if (element.type === 'video') {
        preview.muted = true;
      } else {
        preview.addEventListener('error', () => previewWrap.classList.add('is-broken'));
      }

      previewWrap.appendChild(preview);
      resourceSection.appendChild(previewWrap);

      const setPreviewSrc = (url) => {
        previewWrap.classList.remove('is-broken');
        preview.src = url;
        if (element.type === 'video') {
          try { preview.load(); } catch (error) { /* noop */ }
        }
      };

      // Ajusta el alto a la proporción real del archivo subido
      const fitHeightToUploadedMedia = (url) => {
        if (!lockAspect) return;

        const probe = document.createElement(element.type === 'video' ? 'video' : 'img');

        const apply = () => {
          const sourceWidth = probe.videoWidth || probe.naturalWidth;
          const sourceHeight = probe.videoHeight || probe.naturalHeight;
          if (!sourceWidth || !sourceHeight) return;

          const now = getElement();
          const width = Number(now.width) || 1;
          const height = width / (sourceWidth / sourceHeight);

          editorActions.updateElement(now.id, { height });

          if (heightField) heightField.input.value = height.toFixed(2);
        };

        if (element.type === 'video') {
          probe.addEventListener('loadedmetadata', apply, { once: true });
        } else {
          probe.addEventListener('load', apply, { once: true });
        }

        probe.src = url;
      };

      // Subir imagen o video desde el dispositivo
      const fileInput = createElement('input', {
        classNames: ['inspector-file'],
        attributes: {
          type: 'file',
          accept: element.type === 'video' ? 'video/*' : 'image/*'
        }
      });

      const uploadStatus = createElement('p', { classNames: ['inspector-hint'] });

      const uploadBtn = Button({
        variant: 'primary',
        size: 'sm',
        label: element.type === 'video' ? 'Seleccionar video' : 'Seleccionar imagen',
        className: 'inspector-button',
        onClick: () => fileInput.click()
      });

      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;

        const projectId = store.get('currentProjectId') || getProjectIdFromUrl();
        if (!projectId) {
          window.alert('Abre un proyecto desde el Dashboard para poder subir archivos.');
          fileInput.value = '';
          return;
        }

        const originalLabel = uploadBtn.textContent;
        uploadBtn.disabled = true;
        uploadBtn.textContent = 'Subiendo...';
        uploadStatus.textContent = `Subiendo ${file.name}...`;

        try {
          const url = await uploadAssetFile(file, projectId);
          editorActions.updateElement(element.id, { src: url });
          setPreviewSrc(url);
          fitHeightToUploadedMedia(url);
          urlInput.value = url;
          uploadStatus.textContent = 'Archivo subido y aplicado a la escena.';
        } catch (error) {
          console.error('Error subiendo el archivo:', error);
          const detail = error && error.message ? ` (${error.message})` : '';
          uploadStatus.textContent = `No se pudo subir el archivo${detail}. Revisa Supabase → Storage.`;
          window.alert(
            `No se pudo subir el archivo${detail}.\n\n` +
            'Comprueba en Supabase → Storage que exista el bucket "ar-assets" ' +
            '(o "ar-targets") y sus políticas. Ejecuta supabase/add_asset_bucket.sql si falta.'
          );
        } finally {
          uploadBtn.disabled = false;
          uploadBtn.textContent = originalLabel;
          fileInput.value = '';
        }
      });

      resourceSection.appendChild(uploadBtn);
      resourceSection.appendChild(fileInput);
      resourceSection.appendChild(uploadStatus);

      const urlField = createElement('div', { classNames: ['inspector-field'] });
      urlField.appendChild(createElement('label', { content: 'URL del recurso' }));

      const urlInput = createElement('input', {
        attributes: {
          type: 'text',
          value: element.src || '',
          placeholder: 'https://...'
        }
      });
      urlInput.addEventListener('change', () => {
        const url = urlInput.value.trim();
        editorActions.updateElement(element.id, { src: url });
        setPreviewSrc(url);
      });

      urlField.appendChild(urlInput);
      resourceSection.appendChild(urlField);
      contentDiv.appendChild(resourceSection);
    }

    if (element.type === 'lottie') {
      const sizeSection = createSection('Tamaño');
      const sizeRow = createElement('div', { classNames: ['inspector-row', 'inspector-row--2'] });
      const lottieWidthField = createNumberField('Ancho', element.width ?? 1, (value) => {
        if (!(value > 0)) return;
        const now = getElement();
        editorActions.updateElement(now.id, { width: value });
      }, { step: '0.05', min: 0.01 });
      const lottieHeightField = createNumberField('Alto', element.height ?? 1, (value) => {
        if (!(value > 0)) return;
        const now = getElement();
        editorActions.updateElement(now.id, { height: value });
      }, { step: '0.05', min: 0.01 });
      sizeRow.append(lottieWidthField.wrapper, lottieHeightField.wrapper);
      sizeSection.appendChild(sizeRow);
      contentDiv.appendChild(sizeSection);

      const resourceSection = createSection('Recurso Lottie');
      resourceSection.appendChild(createElement('p', {
        classNames: ['inspector-hint'],
        content: 'Sube un archivo Lottie (.json) a Supabase Storage (bucket ar-assets) o indica una URL. La animación vectorial se reproduce en un plano 2D en Modo Preview y en el Player.'
      }));

      const fileInput = createElement('input', {
        classNames: ['inspector-file'],
        attributes: {
          type: 'file',
          accept: '.json,application/json'
        }
      });

      const uploadStatus = createElement('p', { classNames: ['inspector-hint'] });

      const uploadBtn = Button({
        variant: 'primary',
        size: 'sm',
        label: 'Seleccionar Lottie (.json)',
        className: 'inspector-button',
        onClick: () => fileInput.click()
      });

      const urlField = createElement('div', { classNames: ['inspector-field'] });
      urlField.appendChild(createElement('label', { content: 'URL del Lottie (.json)' }));
      const urlInput = createElement('input', {
        attributes: {
          type: 'text',
          value: element.src || '',
          placeholder: 'https://.../animacion.json'
        }
      });
      urlInput.addEventListener('change', () => {
        const url = urlInput.value.trim();
        const now = getElement();
        editorActions.updateElement(now.id, { src: url });
      });
      urlField.appendChild(urlInput);

      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;

        if (!file.name.toLowerCase().endsWith('.json')) {
          uploadStatus.textContent = 'El archivo debe ser una animación Lottie con extensión .json.';
          fileInput.value = '';
          return;
        }

        // Validación básica del JSON Lottie antes de subirlo
        try {
          const parsed = JSON.parse(await file.text());
          if (!parsed || !Array.isArray(parsed.layers)) {
            throw new Error('Falta la lista "layers"');
          }
        } catch (error) {
          uploadStatus.textContent = 'El archivo .json no parece una animación Lottie válida.';
          fileInput.value = '';
          return;
        }

        const projectId = store.get('currentProjectId') || getProjectIdFromUrl();
        if (!projectId) {
          window.alert('Abre un proyecto desde el Dashboard para poder subir archivos.');
          fileInput.value = '';
          return;
        }

        const originalLabel = uploadBtn.textContent;
        uploadBtn.disabled = true;
        uploadBtn.textContent = 'Subiendo...';
        uploadStatus.textContent = `Subiendo ${file.name}...`;

        try {
          const url = await uploadAssetFile(file, projectId);
          const now = getElement();
          editorActions.updateElement(now.id, { src: url });
          urlInput.value = url;
          uploadStatus.textContent = 'Archivo Lottie subido y aplicado a la escena.';
        } catch (error) {
          console.error('Error subiendo el archivo Lottie:', error);
          const detail = error && error.message ? ` (${error.message})` : '';
          uploadStatus.textContent = `No se pudo subir el archivo Lottie${detail}. Revisa Supabase → Storage.`;
          window.alert(
            `No se pudo subir el archivo Lottie${detail}.\n\n` +
            'Comprueba en Supabase → Storage que exista el bucket "ar-assets" ' +
            '(o "ar-targets") y sus políticas. Ejecuta supabase/add_asset_bucket.sql si falta.'
          );
        } finally {
          uploadBtn.disabled = false;
          uploadBtn.textContent = originalLabel;
          fileInput.value = '';
        }
      });

      resourceSection.appendChild(uploadBtn);
      resourceSection.appendChild(fileInput);
      resourceSection.appendChild(uploadStatus);
      resourceSection.appendChild(urlField);
      contentDiv.appendChild(resourceSection);
    }

    if (element.type === 'model-3d') {
      const resourceSection = createSection('Recurso 3D');
      resourceSection.appendChild(createElement('p', {
        classNames: ['inspector-hint'],
        content: 'Sube un modelo .glb (recomendado) o .gltf a Supabase Storage (bucket ar-assets) o indica una URL. Se renderiza con <a-gltf-model> de A-Frame y reproduce sus animaciones embebidas en Modo Preview y en el Player.'
      }));

      const fileInput = createElement('input', {
        classNames: ['inspector-file', 'inspector-model-file'],
        attributes: {
          type: 'file',
          accept: '.glb,.gltf,model/gltf-binary,model/gltf+json'
        }
      });

      const uploadStatus = createElement('p', { classNames: ['inspector-hint', 'inspector-model-status'] });

      const uploadBtn = Button({
        variant: 'primary',
        size: 'sm',
        label: 'Seleccionar modelo (.glb / .gltf)',
        className: 'inspector-button',
        onClick: () => fileInput.click()
      });

      const urlField = createElement('div', { classNames: ['inspector-field'] });
      urlField.appendChild(createElement('label', { content: 'URL del modelo (.glb / .gltf)' }));
      const urlInput = createElement('input', {
        attributes: {
          type: 'text',
          value: element.src || '',
          placeholder: 'https://.../modelo.glb'
        }
      });
      urlInput.addEventListener('change', () => {
        const url = urlInput.value.trim();
        const now = getElement();
        editorActions.updateElement(now.id, { src: url });
      });
      urlField.appendChild(urlInput);

      // Comprobaciones básicas antes de subir: evita archivos que A-Frame no
      // podrá cargar (GLB sin cabecera, .gltf con recursos externos, etc.).
      const validateModelFile = async (file) => {
        const lowerName = String(file.name || '').toLowerCase();
        const isGlb = lowerName.endsWith('.glb');
        const isGltf = lowerName.endsWith('.gltf');
        if (!isGlb && !isGltf) {
          return 'El archivo debe ser un modelo 3D con extensión .glb o .gltf.';
        }
        if (!file.size) return 'El archivo está vacío.';

        if (isGlb) {
          try {
            const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
            const magic = String.fromCharCode.apply(null, Array.from(header));
            if (magic !== 'glTF') {
              return 'El archivo .glb no es un GLB válido (falta la cabecera glTF).';
            }
          } catch (error) {
            return 'No se pudo leer el archivo .glb.';
          }
          return '';
        }

        try {
          const json = JSON.parse(await file.text());
          if (!json || typeof json !== 'object' || !json.asset || !json.asset.version) {
            return 'El archivo .gltf no parece un glTF válido (falta "asset.version").';
          }
          const references = [
            ...(Array.isArray(json.buffers) ? json.buffers : []),
            ...(Array.isArray(json.images) ? json.images : [])
          ]
            .map(item => (item && typeof item.uri === 'string' ? item.uri : ''))
            .filter(Boolean);
          const hasRelativeUris = references.some(uri => (
            !uri.startsWith('data:') && !/^https?:\/\//i.test(uri)
          ));
          if (hasRelativeUris) {
            return 'Este .gltf referencia archivos externos (.bin o texturas). Exporta un .glb o un .gltf con recursos embebidos (data:).';
          }
        } catch (error) {
          return 'El archivo .gltf no es un JSON válido.';
        }
        return '';
      };

      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;

        uploadStatus.textContent = 'Comprobando archivo...';
        const validationError = await validateModelFile(file);
        if (validationError) {
          uploadStatus.textContent = validationError;
          fileInput.value = '';
          return;
        }

        const projectId = store.get('currentProjectId') || getProjectIdFromUrl();
        if (!projectId) {
          uploadStatus.textContent = 'Abre un proyecto desde el Dashboard para poder subir archivos.';
          fileInput.value = '';
          return;
        }

        const originalLabel = uploadBtn.textContent;
        uploadBtn.disabled = true;
        uploadBtn.textContent = 'Subiendo...';
        uploadStatus.textContent = `Subiendo ${file.name}...`;

        try {
          const url = await uploadAssetFile(file, projectId);
          const now = getElement();
          editorActions.updateElement(now.id, { src: url });
          urlInput.value = url;
          uploadStatus.textContent = 'Modelo 3D subido y aplicado a la escena.';
        } catch (error) {
          console.error('Error subiendo el modelo 3D:', error);
          const detail = error && error.message ? ` (${error.message})` : '';
          uploadStatus.textContent = `No se pudo subir el modelo 3D${detail}. Revisa Supabase → Storage.`;
          window.alert(
            `No se pudo subir el modelo 3D${detail}.\n\n` +
            'Comprueba en Supabase → Storage que exista el bucket "ar-assets" ' +
            '(o "ar-targets") y sus políticas. Ejecuta supabase/add_asset_bucket.sql si falta.'
          );
        } finally {
          uploadBtn.disabled = false;
          uploadBtn.textContent = originalLabel;
          fileInput.value = '';
        }
      });

      resourceSection.appendChild(uploadBtn);
      resourceSection.appendChild(fileInput);
      resourceSection.appendChild(uploadStatus);
      resourceSection.appendChild(urlField);

      const animRow = createElement('label', { classNames: ['inspector-checkbox'] });
      const animInput = createElement('input', {
        attributes: { type: 'checkbox', 'aria-label': 'Reproducir animaciones embebidas del modelo' }
      });
      animInput.checked = element.playAnimations !== false;
      animInput.addEventListener('change', () => {
        const now = getElement();
        editorActions.updateElement(now.id, { playAnimations: animInput.checked });
      });
      animRow.append(animInput, createElement('span', { content: 'Reproducir animaciones embebidas' }));
      resourceSection.appendChild(animRow);
      resourceSection.appendChild(createElement('p', {
        classNames: ['inspector-hint'],
        content: 'Si el GLB incluye clips de animación (esqueleto o morph targets), se reproduce el primer clip en bucle. Desmarca esta opción para mostrarlo en su pose inicial. Al cargar se ajusta su tamaño a ~1 unidad y se centra en el origen; usa los gizmos para escalarlo, moverlo o rotarlo.'
      }));

      contentDiv.appendChild(resourceSection);
    }

    if (element.type === 'text') {
      const section = createSection('Texto');

      const valueField = createElement('div', { classNames: ['inspector-field'] });
      valueField.appendChild(createElement('label', { content: 'Contenido' }));
      const valueInput = createElement('input', {
        attributes: { type: 'text', value: element.value || '' }
      });
      valueInput.addEventListener('input', () => {
        editorActions.updateElement(element.id, { value: valueInput.value });
      });
      valueField.appendChild(valueInput);
      section.appendChild(valueField);

      // Selector de fuente agrupado por estilo. El valor es la URL del
      // recurso MSDF que recibe el atributo `font` del `a-text` en la escena.
      const fontField = createElement('div', { classNames: ['inspector-field'] });
      fontField.appendChild(createElement('label', {
        attributes: { for: 'inspector-text-font' },
        content: 'Fuente'
      }));
      const fontSelect = createElement('select', {
        attributes: {
          id: 'inspector-text-font',
          'aria-label': 'Fuente del texto'
        }
      });
      TEXT_FONT_GROUPS.forEach((group) => {
        const optgroup = createElement('optgroup', {
          attributes: { label: group.label }
        });
        group.fonts.forEach((font) => {
          const option = createElement('option', {
            attributes: { value: font.value },
            content: font.label
          });
          option.style.fontFamily = font.family;
          optgroup.appendChild(option);
        });
        fontSelect.appendChild(optgroup);
      });
      fontSelect.value = normalizeTextFont(element.font);
      fontSelect.style.fontFamily = getTextFontFamily(fontSelect.value);
      fontSelect.addEventListener('change', () => {
        const now = getElement();
        editorActions.updateElement(now.id, { font: fontSelect.value });
        fontSelect.style.fontFamily = getTextFontFamily(fontSelect.value);
      });
      fontField.appendChild(fontSelect);
      section.appendChild(fontField);

      const colorField = createElement('div', { classNames: ['inspector-field'] });
      colorField.appendChild(createElement('label', { content: 'Color' }));
      const colorInput = createElement('input', {
        attributes: { type: 'color', value: element.color || '#FFFFFF' }
      });
      colorInput.addEventListener('input', () => {
        editorActions.updateElement(element.id, { color: colorInput.value });
      });
      colorField.appendChild(colorInput);
      section.appendChild(colorField);

      // Opacidad de los glifos (el texto nunca pinta fondo, solo el texto).
      const rawOpacity = Number(element.opacity);
      const textOpacity = element.opacity === '' || element.opacity === null
        || element.opacity === undefined || !Number.isFinite(rawOpacity)
        ? 1
        : Math.max(0, Math.min(1, rawOpacity));
      const opacityField = createElement('div', { classNames: ['inspector-field'] });
      opacityField.appendChild(createElement('label', {
        attributes: { for: 'inspector-text-opacity' },
        content: 'Opacidad'
      }));
      const opacityInput = createElement('input', {
        classNames: ['inspector-text-opacity'],
        attributes: {
          id: 'inspector-text-opacity',
          type: 'range',
          min: '0',
          max: '1',
          step: '0.05',
          value: String(textOpacity),
          'aria-label': 'Opacidad del texto'
        }
      });
      opacityInput.addEventListener('input', () => {
        const now = getElement();
        editorActions.updateElement(now.id, { opacity: Number(opacityInput.value) });
      });
      opacityField.appendChild(opacityInput);
      section.appendChild(opacityField);

      contentDiv.appendChild(section);
    }

    if (element.type === 'box') {
      const section = createSection('Apariencia');

      const colorField = createElement('div', { classNames: ['inspector-field'] });
      colorField.appendChild(createElement('label', { content: 'Color' }));
      const colorInput = createElement('input', {
        attributes: { type: 'color', value: element.color || '#FF0000' }
      });
      colorInput.addEventListener('input', () => {
        editorActions.updateElement(element.id, { color: colorInput.value });
      });
      colorField.appendChild(colorInput);
      section.appendChild(colorField);

      contentDiv.appendChild(section);
    }

    // -----------------------------------------------------------------------
    // Efecto CSS (.anim-fade-in / .anim-blur-in / .anim-blink / .anim-pulse / .anim-slide-up)
    // -----------------------------------------------------------------------
    const cssSection = createSection('Efecto CSS');
    const cssField = createElement('div', { classNames: ['inspector-field'] });
    cssField.appendChild(createElement('label', { content: 'Animación CSS' }));

    const cssSelect = createElement('select', {
      classNames: ['inspector-effect-select'],
      attributes: { 'aria-label': 'Efecto CSS' }
    });
    CSS_EFFECT_OPTIONS.forEach(({ value, label }) => {
      cssSelect.appendChild(createElement('option', {
        attributes: { value },
        content: label
      }));
    });
    cssSelect.value = element.cssEffect || '';

    const handleEffectChange = (effectClass) => {
      console.log('Efecto seleccionado:', effectClass);

      const now = getElement();
      if (!now) {
        console.error('❌ No hay elemento seleccionado para aplicar el efecto CSS');
        return;
      }

      const selectedValue = effectClass || '';

      // 1. Actualizar estado local del elemento (inmutable en el store).
      now.cssEffect = selectedValue;
      editorActions.updateElement(now.id, { cssEffect: selectedValue });

      // 2. Aplicar clase a la entidad 3D (raíz con data-id del elemento) y
      //    la animación nativa A-Frame equivalente sobre la entidad visual
      //    para que el efecto se renderice en WebGL.
      const entity = document.querySelector(`[data-id="${now.id}"]`);
      if (entity) {
        const currentClasses = entity.className || entity.getAttribute('class') || '';
        const cleanClasses = currentClasses
          .split(/\s+/)
          .filter((c) => c && !c.startsWith('anim-'))
          .join(' ');
        const finalClass = selectedValue
          ? `${cleanClasses} ${selectedValue}`.trim()
          : cleanClasses;
        entity.setAttribute('class', finalClass);

        const visual = entity.querySelector('.cti-visual') || entity;
        if (visual) {
          if (hasNativeCssEffect(selectedValue)) {
            applyCssEffectNativeAnimation(visual, selectedValue, true);
          } else {
            applyCssEffectNativeAnimation(visual, '', false);
          }
        }
        console.log('✅ Clase aplicada:', finalClass);
      } else {
        console.error('❌ Entidad no encontrada con data-id:', now.id);
      }

      // Diagnóstico: entidades de la escena que tienen data-id.
      console.log('Entidades en escena:', document.querySelectorAll('[data-id]'));

      // 3. Guardar en Supabase (onUpdateElement -> saveProject -> scene_data).
      saveProject().catch((error) => {
        console.error('❌ Error al guardar:', error);
      });
    };

    cssSelect.addEventListener('change', (event) => {
      handleEffectChange(event && event.target ? event.target.value : cssSelect.value);
    });
    cssField.appendChild(cssSelect);
    cssSection.appendChild(cssField);
    cssSection.appendChild(createElement('p', {
      classNames: ['inspector-hint'],
      content: 'Usa las clases de src/styles/animations.css. Se reproducen al entrar en Modo Preview y en el Player.'
    }));
    contentDiv.appendChild(cssSection);

    // -----------------------------------------------------------------------
    // Animación nativa A-Frame (atributo animation)
    // -----------------------------------------------------------------------
    const animSection = createSection('Animación');
    animSection.appendChild(createElement('p', {
      classNames: ['inspector-hint'],
      content: 'Animación nativa de A-Frame. Elige una animación predefinida (rotación continua, flotación o rebote) o personaliza property, to, dur y loop. Se reproduce en Modo Preview y en el Player.'
    }));

    let currentAnim = normalizeAnimation(element.animation);
    const animFieldInputs = [];
    const animFieldContainers = [];

    const animEnabled = createElement('input', {
      attributes: {
        id: 'inspector-animation-enabled',
        type: 'checkbox',
        'aria-label': 'Activar animación'
      }
    });
    animEnabled.checked = Boolean(currentAnim);
    const animToggleRow = createElement('label', { classNames: ['inspector-checkbox'] });
    animToggleRow.append(animEnabled, createElement('span', { content: 'Activar animación' }));
    animSection.appendChild(animToggleRow);

    const typeField = createElement('div', { classNames: ['inspector-field'] });
    typeField.appendChild(createElement('label', {
      attributes: { for: 'inspector-animation-type' },
      content: 'Tipo de animación'
    }));
    const typeSelect = createElement('select', {
      classNames: ['inspector-animation-type'],
      attributes: {
        id: 'inspector-animation-type',
        'aria-label': 'Tipo de animación'
      }
    });
    ANIMATION_TYPE_OPTIONS.forEach(({ value, label }) => {
      typeSelect.appendChild(createElement('option', {
        attributes: { value },
        content: label
      }));
    });
    typeSelect.value = currentAnim ? currentAnim.type : 'custom';
    typeField.appendChild(typeSelect);
    animSection.appendChild(typeField);

    const propField = createElement('div', { classNames: ['inspector-field'] });
    propField.appendChild(createElement('label', { content: 'Propiedad (property)' }));
    const propSelect = createElement('select', {
      classNames: ['inspector-animation-property'],
      attributes: {
        id: 'inspector-animation-property',
        'aria-label': 'Propiedad de la animación'
      }
    });
    [
      ['position', 'Posición (position)'],
      ['rotation', 'Rotación (rotation)'],
      ['scale', 'Escala (scale)']
    ].forEach(([value, label]) => {
      propSelect.appendChild(createElement('option', {
        attributes: { value },
        content: label
      }));
    });
    propSelect.value = currentAnim ? currentAnim.property : 'position';
    propField.appendChild(propSelect);
    animSection.appendChild(propField);

    const toRow = createElement('div', { classNames: ['inspector-row'] });
    const toInputs = {};
    ['x', 'y', 'z'].forEach((axis) => {
      const currentTo = currentAnim ? currentAnim.to : DEFAULT_ANIMATION_TO.position;
      const field = createNumberField(`Destino (to) ${axis.toUpperCase()}`, currentTo[axis], (value) => {
        if (!currentAnim) return;
        currentAnim = {
          ...currentAnim,
          to: { ...currentAnim.to, [axis]: value }
        };
        const now = getElement();
        editorActions.updateElement(now.id, {
          animation: { ...currentAnim, to: { ...currentAnim.to } }
        });
      }, { step: '0.1' });
      toInputs[axis] = field.input;
      animFieldInputs.push(field.input);
      toRow.appendChild(field.wrapper);
    });
    animSection.appendChild(toRow);

    const durField = createNumberField(
      'Duración (dur, ms)',
      currentAnim ? currentAnim.dur : 1000,
      (value) => {
        if (!currentAnim) return;
        const dur = Math.max(1, Math.round(value));
        currentAnim = { ...currentAnim, dur };
        durField.input.value = String(dur);
        const now = getElement();
        editorActions.updateElement(now.id, {
          animation: { ...currentAnim, to: { ...currentAnim.to } }
        });
      },
      { step: '50', min: 1 }
    );
    animFieldInputs.push(durField.input);
    animSection.appendChild(durField.wrapper);

    const loopRow = createElement('label', { classNames: ['inspector-checkbox'] });
    const loopInput = createElement('input', {
      attributes: { type: 'checkbox', 'aria-label': 'Repetir animación' }
    });
    loopInput.checked = currentAnim ? currentAnim.loop : true;
    loopRow.append(loopInput, createElement('span', { content: 'Repetir (loop)' }));
    animFieldInputs.push(loopInput);
    animSection.appendChild(loopRow);

    animFieldContainers.push(typeField, propField, toRow, durField.wrapper, loopRow);
    animFieldInputs.push(typeSelect, propSelect);

    const syncAnimInputs = () => {
      const cfg = currentAnim;
      const property = cfg ? cfg.property : 'position';
      typeSelect.value = cfg ? cfg.type : 'custom';
      propSelect.value = property;
      const fallbackTo = DEFAULT_ANIMATION_TO[property] || DEFAULT_ANIMATION_TO.position;
      ['x', 'y', 'z'].forEach((axis) => {
        toInputs[axis].value = String(cfg ? cfg.to[axis] : fallbackTo[axis]);
      });
      durField.input.value = String(cfg ? cfg.dur : 1000);
      loopInput.checked = cfg ? cfg.loop : true;
    };

    const setAnimFieldsEnabled = (enabled) => {
      animFieldInputs.forEach((input) => { input.disabled = !enabled; });
      animFieldContainers.forEach((node) => { node.style.opacity = enabled ? '' : '0.5'; });
      animSection.classList.toggle('is-disabled', !enabled);
    };

    const commitAnim = () => {
      if (!currentAnim) return;
      const now = getElement();
      editorActions.updateElement(now.id, {
        animation: { ...currentAnim, to: { ...currentAnim.to } }
      });
    };

    animEnabled.addEventListener('change', () => {
      currentAnim = animEnabled.checked
        ? createDefaultAnimation(propSelect.value || 'position', typeSelect.value || 'custom')
        : null;
      setAnimFieldsEnabled(Boolean(currentAnim));
      syncAnimInputs();
      const now = getElement();
      // Al desactivar hay que persistir animation: null (commitAnim ignora null)
      editorActions.updateElement(now.id, {
        animation: currentAnim ? { ...currentAnim, to: { ...currentAnim.to } } : null
      });
    });

    typeSelect.addEventListener('change', () => {
      if (!currentAnim) return;
      const type = ANIMATION_TYPE_OPTIONS.some((option) => option.value === typeSelect.value)
        ? typeSelect.value
        : 'custom';
      currentAnim = createDefaultAnimation(propSelect.value || 'position', type);
      syncAnimInputs();
      commitAnim();
    });

    propSelect.addEventListener('change', () => {
      if (!currentAnim) return;
      const property = ['position', 'rotation', 'scale'].includes(propSelect.value)
        ? propSelect.value
        : 'position';
      // Cambiar la propiedad a mano convierte la animación en personalizada.
      currentAnim = {
        ...currentAnim,
        type: 'custom',
        property,
        to: { ...DEFAULT_ANIMATION_TO[property] },
        easing: 'easeInOutQuad',
        dir: 'normal'
      };
      syncAnimInputs();
      commitAnim();
    });

    loopInput.addEventListener('change', () => {
      if (!currentAnim) return;
      currentAnim = { ...currentAnim, loop: loopInput.checked };
      commitAnim();
    });

    setAnimFieldsEnabled(Boolean(currentAnim));
    syncAnimInputs();
    contentDiv.appendChild(animSection);

    contentDiv.appendChild(Button({
      variant: 'ghost',
      size: 'sm',
      label: 'Eliminar elemento',
      className: 'btn--danger inspector-delete',
      onClick: () => editorActions.deleteElement(element.id)
    }));
  };

  const unsubscribes = [
    store.subscribe('selectedElementId', renderControls),
    store.subscribe('editorElements', () => {
      renderList();
      if (syncTransformInputs) syncTransformInputs();
    }),
    store.subscribe('isPreviewMode', (value) => {
      previewToggle.checked = Boolean(value);
      previewHint.style.display = value ? '' : 'none';
    }),
    store.subscribe('showTargetReference', (value) => {
      referenceToggle.checked = Boolean(value);
    }),
    store.subscribe('targetReferenceOpacity', (value) => {
      const opacity = clampTargetReferenceOpacity(value);
      referenceOpacityInput.value = String(opacity);
      referenceOpacityValue.textContent = formatOpacity(opacity);
    })
  ];

  onViewCleanup(() => {
    unsubscribes.forEach((unsubscribe) => unsubscribe());
  });

  renderControls();

  return container;
}
