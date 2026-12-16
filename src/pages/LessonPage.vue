<!-- Страница урока: 3D-конфигуратор одной модели. Задания курса считает
     трекер (src/scorm), сюда он попадает через события конфигуратора. -->
<template>
  <div class="lesson">
    <!--
      Внутри LMS кнопки «к каталогу» нет намеренно. В режиме
      --lessons=files каталог лежит в другом HTML-документе, и переход
      к нему из SCO — это перезагрузка документа внутри фрейма, то есть
      второй Initialize в одной сессии LMS. После этого LMS считает
      попытку закрытой и уроки перестают открываться.

      Вне LMS (backToCatalog) кнопка есть: SCO-сессии там нет, поэтому
      из «?lesson=» переход идёт через pushState, а из lesson-<id>.html —
      обычной загрузкой index.html.
    -->
    <header v-if="!viewer" class="lesson-bar">
      <a
        v-if="backToCatalog"
        class="lesson-back"
        :href="catalogHref()"
        @click="onBack"
      >
        ← К каталогу
      </a>
      <h1 class="lesson-title">{{ model.name }}</h1>
    </header>

    <div class="configurator">
      <!-- Шторка сайдбара -->
      <div
        class="sidebar-drawer"
        :class="{ 'sidebar-drawer--open': panels.sidebarOpen.value }"
      >
        <ConfigSidebar
          :parts="parts"
          :part-tree="partTree"
          :hidden-node-ids="hiddenNodeIds"
          :texture-packs="model.texturePacks"
          :selected-part="selectedPart"
          :selected-texture-pack="selectedTexturePack"
          :light-position="light"
          :show-light-helper="showLightHelper"
          :show-lighting-ui="showLightingUI"
          :title="model.name"
          @select-part="selectPart"
          @select-texture-pack="selectTexturePack"
          @toggle-node-visibility="toggleNodeVisibility"
          @hide-all="() => setAllVisible(false)"
          @show-all="() => setAllVisible(true)"
          @reset="resetLessonConfiguration"
          @light-position-change="updateLightPosition"
          @light-helper-toggle="showLightHelper = $event"
          @toggle-lighting-ui="onToggleLightingUI"
        />

        <!-- Кнопка-закладка-->
        <button
          class="sidebar-tab"
          @click="toggleSidebar"
          :aria-label="
            panels.sidebarOpen.value
              ? 'Закрыть панель настроек'
              : 'Открыть панель настроек'
          "
          :aria-expanded="panels.sidebarOpen.value"
          aria-controls="configurator-sidebar"
        >
          <svg
            v-if="panels.sidebarOpen.value"
            viewBox="0 0 24 24"
            width="22"
            height="22"
            aria-hidden="true"
            focusable="false"
          >
            <path
              fill="currentColor"
              d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"
            />
          </svg>
          <svg
            v-else
            viewBox="0 0 24 24"
            width="22"
            height="22"
            aria-hidden="true"
            focusable="false"
          >
            <path
              fill="currentColor"
              d="M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z"
            />
          </svg>
        </button>
      </div>

      <!-- Тёмный оверлей (только для левого сайдбара — info panel самодостаточен) -->
      <div
        v-if="panels.sidebarOpen.value"
        class="mobile-overlay"
        @click="closeAllPanels"
        aria-hidden="true"
      />

      <div class="viewer-wrapper">
        <label v-if="selectedPart" class="part-material">
          Материал детали
          <select
            :value="polishedPartIds.has(selectedPart.id) ? 'polished' : 'original'"
            @change="changePartMaterial"
          >
            <option value="original">Исходный материал</option>
            <option value="polished">Полированный металл</option>
          </select>
        </label>

        <div
          class="focus-controls-wrapper"
          :class="{
            'focus-controls-wrapper--lifted': panels.animationControlsOpen.value,
          }"
        >
          <div class="focus-controls-panel">
            <div class="focus-controls-header">
              <h3>Вид модели</h3>
            </div>
            <div class="focus-controls-body">
              <label class="focus-control-label">
                <input
                  type="checkbox"
                  :checked="view.focusOnSelectedPart"
                  @change="toggleFocusMode"
                />
                Фокус на детали
              </label>
              <label class="edges-control-label" title="Отображать контуры и геометрические рёбра деталей">
                <input type="checkbox" v-model="view.showPartEdges" />
                Включить ребра
              </label>
            </div>
          </div>
        </div>

        <ModelViewer
          :model-path="model.path!"
          :polished-part-ids="polishedPartIds"
          :selected-part="selectedPart"
          :selected-texture-pack="selectedTexturePack"
          :hidden-node-ids="hiddenNodeIds"
          :focus-on-selected-part="view.focusOnSelectedPart"
          :show-part-edges="view.showPartEdges"
          :is-animation-playing="animation.isPlaying"
          :animation-time="animation.seekTime"
          :animation-speed="animation.speed"
          :animation-loop="animation.loop"
          :light-position="light"
          :show-light-helper="showLightHelper"
          :show-lighting-ui="showLightingUI"
          @parts-loaded="onPartsLoaded"
          @part-click="selectPart"
          @animations-loaded="onAnimationsLoaded"
          @animation-time-update="onAnimationTimeUpdate"
          @animation-finished="onAnimationFinished"
        />

        <!-- Контролы анимации -->
        <div
          class="animation-controls-wrapper"
          :class="{
            'animation-controls-wrapper--open': panels.animationControlsOpen.value,
          }"
        >
          <AnimationControls
            :has-animations="animation.hasAnimations"
            :is-playing="animation.isPlaying"
            :current-time="animation.currentTime"
            :duration="animation.duration"
            :loop="animation.loop"
            :playback-speed="animation.speed"
            :expanded="panels.animationControlsOpen.value"
            @toggle-expanded="toggleAnimationControls"
            @play="playAnimation"
            @pause="pauseAnimation"
            @seek="seekAnimation"
            @speed-change="changeAnimationSpeed"
            @loop-change="changeAnimationLoop"
          />
        </div>
      </div>

      <!-- Панель информации о модели -->
      <div
        class="info-panel-drawer"
        :class="{ 'info-panel-drawer--open': panels.infoPanelOpen.value }"
      >
        <button
          class="info-panel-tab"
          @click="toggleInfoPanel"
          :aria-label="
            panels.infoPanelOpen.value
              ? 'Закрыть панель информации о модели'
              : 'Открыть панель информации о модели'
          "
          :aria-expanded="panels.infoPanelOpen.value"
          aria-controls="model-info-panel"
        >
          <svg
            v-if="panels.infoPanelOpen.value"
            viewBox="0 0 24 24"
            width="22"
            height="22"
            aria-hidden="true"
            focusable="false"
          >
            <path
              fill="currentColor"
              d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"
            />
          </svg>
          <svg
            v-else
            viewBox="0 0 24 24"
            width="22"
            height="22"
            aria-hidden="true"
            focusable="false"
          >
            <path
              fill="currentColor"
              d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"
            />
          </svg>
        </button>

        <div class="info-panel-content">
          <ModelInfoPanel :model="model" />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { defineAsyncComponent, onMounted, shallowRef, watch } from "vue";
import AnimationControls from "@/configurator/components/AnimationControls.vue";
import ConfigSidebar from "@/configurator/components/ConfigSidebar.vue";
import ModelInfoPanel from "@/configurator/components/ModelInfoPanel.vue";
import { useConfigurator } from "@/configurator/composables/useConfigurator";
import type { ConfiguratorEventHandler } from "@/configurator/events";
import type { Model } from "@/configurator/types/models";
import { catalogHref, goToCatalog } from "@/scorm/lesson";
import type { LessonTracker } from "@/scorm/tracker";

/**
 * 3D-сцена (three.js, ~600 КБ) грузится только на странице урока: в
 * каталоге моделей она не нужна — там нет WebGL.
 */
const ModelViewer = defineAsyncComponent(
  () => import("@/configurator/components/ModelViewer.vue"),
);

const props = defineProps<{
  model: Model;
  tracker: LessonTracker;
  /** Лёгкий вьюер (embed-<id>.html): шапка урока скрыта — вставка в
   *  чужой курс работает как картинка, без лишнего chrome. */
  viewer?: boolean;
  /** Кнопка «К каталогу» в шапке: только вне LMS, где смена документа
   *  безопасна. Внутри SCO она дала бы второй Initialize. */
  backToCatalog?: boolean;
}>();

/** Возврат в галерею: вне LMS документ можно менять, внутри SCORM — нельзя. */
function onBack(event: MouseEvent): void {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return; // «открыть в новой вкладке» — отдаём браузеру
  }
  event.preventDefault();
  goToCatalog({ allowDocumentChange: props.backToCatalog === true });
}

/** Мост «события 3D-конфигуратора → задания курса». Здесь нет ни CSS-классов,
 *  ни обращений к DOM: UI сообщает смысл действия, трекер решает, что с ним делать. */
const onConfiguratorEvent: ConfiguratorEventHandler = (signal) => {
  switch (signal.event) {
    case "model-loaded":
      props.tracker.noteAnimations(props.model.id, signal.payload.hasAnimations);
      props.tracker.mark("model-loaded", props.model.id);
      break;
    case "part-selected":
      // Пустой клик по сцене снимает выделение — это не задание.
      if (signal.payload.part) {
        props.tracker.mark("part-selected", props.model.id);
      }
      break;
    case "animation-played":
      props.tracker.mark("animation-played", props.model.id);
      break;
    default:
      break;
  }
};

const {
  parts,
  selectedPart,
  selectedTexturePack,
  partTree,
  hiddenNodeIds,
  animation,
  view,
  light,
  showLightHelper,
  showLightingUI,
  panels,
  onPartsLoaded,
  onAnimationsLoaded,
  onAnimationTimeUpdate,
  onAnimationFinished,
  selectPart,
  selectTexturePack,
  toggleNodeVisibility,
  setAllVisible,
  updateLightPosition,
  playAnimation,
  pauseAnimation,
  seekAnimation,
  changeAnimationSpeed,
  changeAnimationLoop,
  toggleSidebar,
  toggleInfoPanel,
  toggleAnimationControls,
  closeAllPanels,
  resetConfiguration,
  toggleFocusMode,
} = useConfigurator({ model: props.model, onEvent: onConfiguratorEvent });

const polishedPartIds = shallowRef(new Set<string>());

function changePartMaterial(event: Event) {
  const part = selectedPart.value;
  if (!part) return;
  const ids = new Set(polishedPartIds.value);
  if ((event.target as HTMLSelectElement).value === "polished") {
    ids.add(part.id);
  } else {
    ids.delete(part.id);
  }
  polishedPartIds.value = ids;
}

function resetLessonConfiguration() {
  polishedPartIds.value = new Set();
  resetConfiguration();
}

/** Тумблер блока освещения: состояние живёт в useConfigurator (и в
 *  localStorage там же), сюда приходит только значение из сайдбара. */
function onToggleLightingUI(value: boolean): void {
  showLightingUI.value = value;
}

// Заголовок вкладки/фрейма в LMS: имя урока, а не «Конфигуратор».
onMounted(() => {
  document.title = `${props.model.name} — 3D-конфигуратор`;
});

watch(
  () => props.model,
  (model) => {
    document.title = `${model.name} — 3D-конфигуратор`;
  },
);
</script>

<style scoped>
.lesson {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
}

/* ---- верхняя полоса урока ---- */
.lesson-bar {
  display: flex;
  align-items: center;
  gap: 8px 16px;
  flex-wrap: wrap;
  flex-shrink: 0;
  padding: 8px 16px;
  background: #fff;
  border-bottom: 1px solid #e0e0e0;
}

.lesson-back {
  color: #357abd;
  font-size: 14px;
  text-decoration: none;
  white-space: nowrap;
  border-radius: 6px;
  padding: 4px 8px;
}
.lesson-back:hover {
  background: #f0f7ff;
  text-decoration: underline;
}

.lesson-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: #00364a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.part-material {
  position: absolute;
  top: 16px;
  right: 16px;
  z-index: 12;
  display: grid;
  gap: 8px;
  box-sizing: border-box;
  width: 220px;
  max-width: calc(100% - 64px);
  padding: 12px;
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
  font-size: 14px;
  color: #00364a;
}

.part-material select {
  width: 100%;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid #aebac3;
  border-radius: 6px;
  font: inherit;
  background: #fff;
  color: inherit;
}

.configurator {
  display: flex;
  flex: 1;
  min-height: 0;
  width: 100%;
  position: relative;
}

/* Обёртка сайдбара */
.sidebar-drawer {
  display: flex;
  flex-direction: row;
  flex-shrink: 0;
  position: relative;
  z-index: 100;
}

.sidebar-tab {
  display: none;
}

.mobile-overlay {
  display: none;
}

.viewer-wrapper {
  flex: 1;
  height: 100%;
  min-width: 0;
  background: #f5f5f5;
  position: relative;
  display: flex;
  flex-direction: column;
}

.focus-controls-wrapper {
  position: absolute;
  /* Явно якорим к правому нижнему углу viewer-wrapper */
  inset: auto 20px 20px auto;
  top: auto !important;
  left: auto !important;
  right: 20px !important;
  bottom: 20px !important;
  width: max-content;
  max-width: 280px;
  z-index: 12;
  pointer-events: auto;
}

.focus-controls-panel {
  background: white;
  border-radius: 8px;
  padding: 12px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
  min-width: 210px;
  width: max-content;
  display: inline-block;
}

.focus-controls-header {
  margin-bottom: 10px;
}

.focus-controls-header h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: #333;
}

.focus-controls-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* В стиле чекбокса "Повтор" из AnimationControls */
.focus-control-label,
.edges-control-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: #666;
  cursor: pointer;
  user-select: none;
}

.focus-control-label input[type='checkbox'],
.edges-control-label input[type='checkbox'] {
  width: 18px;
  height: 18px;
  cursor: pointer;
  accent-color: #4a90e2;
}

.animation-controls-wrapper {
  position: absolute;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  max-width: 600px;
}

/* Развёрнутая плашка — широкая, свёрнутая (пилюля) — по размеру содержимого */
.animation-controls-wrapper--open {
  width: 400px;
  /* Выше панели «Фокус», чтобы список скоростей не оказывался под ней */
  z-index: 13;
}

/* Узкий десктоп: по центру плашка наезжает на панель «Фокус» в правом
   нижнем углу (400 px плашки + 230 px панели не помещаются). Уводим её
   влево и разрешаем сужаться, чтобы «Фокус на детали» оставался доступен.
   Порог 1180 px — это 320 px сайдбара + 860 px вьюера, где ровно
   сходятся края. Правило стоит до мобильного блока: тот перекрывает его
   своими left/max-width. */
@media (max-width: 1180px) {
  .animation-controls-wrapper {
    left: 20px;
    transform: none;
    max-width: calc(100% - 260px);
  }
}

/* Пустые области шторок не перехватывают клики: интерактивны только кнопки и содержимое */
.sidebar-drawer,
.info-panel-drawer {
  pointer-events: none;
}

.sidebar-drawer > *,
.info-panel-drawer > * {
  pointer-events: auto;
}

/* ========== Панель информации о модели ========== */
.info-panel-drawer {
  position: absolute;
  top: 0;
  right: 0;
  height: 100%;
  display: flex;
  flex-direction: row;
  z-index: 90;
  transform: translateX(300px);
  transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}

.info-panel-drawer--open {
  transform: translateX(0);
  z-index: 101;
}

.info-panel-tab {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 44px;
  min-height: 72px;
  align-self: center;
  background: #4a90e2;
  color: white;
  border: none;
  border-radius: 12px 0 0 12px;
  cursor: pointer;
  box-shadow: -3px 2px 10px rgba(0, 0, 0, 0.25);
  padding: 10px 0;
  touch-action: manipulation;
}

.info-panel-tab:focus-visible {
  outline: 3px solid #ffd600;
  outline-offset: 2px;
}

.info-panel-content {
  width: 300px;
  height: 100%;
  overflow-y: auto;
  background: white;
  border-left: 1px solid #e0e0e0;
  flex-shrink: 0;
}

/* ========================================================
   Мобильные стили (≤ 768px)
   ======================================================== */
@media (max-width: 768px) {
  .lesson-bar {
    padding: 6px 10px;
  }

  .lesson-title {
    font-size: 15px;
  }

  /* Сайдбар */
  .sidebar-drawer {
    position: absolute;
    top: 0;
    left: 0;
    height: 100%;
    transform: translateX(-320px);
    transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
    flex-direction: row;
    align-items: flex-start;
  }

  .sidebar-drawer--open {
    transform: translateX(0);
  }

  /* Кнопка-закладка */
  .sidebar-tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 44px;
    min-height: 72px;
    align-self: center;
    background: #4a90e2;
    color: white;
    border: none;
    border-radius: 0 12px 12px 0;
    cursor: pointer;
    box-shadow: 3px 2px 10px rgba(0, 0, 0, 0.25);
    padding: 10px 0;
    touch-action: manipulation;
  }

  .sidebar-tab:focus-visible {
    outline: 3px solid #ffd600;
    outline-offset: 2px;
  }

  /* Тёмный оверлей */
  .mobile-overlay {
    display: block;
    position: absolute;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    z-index: 99;
    cursor: pointer;
    backdrop-filter: blur(1px);
  }

  .viewer-wrapper {
    width: 100%;
    flex: 1;
  }

  /* Контролы анимации: свёрнутая пилюля слева, развёрнутая — шторка снизу */
  .animation-controls-wrapper {
    bottom: 16px;
    left: 16px;
    transform: none;
    max-width: none;
  }

  .animation-controls-wrapper--open {
    left: 0;
    right: 0;
    bottom: 0;
    transform: none;
    width: auto;
    min-width: unset;
    background: white;
    border-radius: 16px 16px 0 0;
    box-shadow: 0 -4px 20px rgba(0, 0, 0, 0.18);
  }

  /* Пока плашка анимации развёрнута, «Фокус» поднимается над ней */
  .focus-controls-wrapper--lifted {
    bottom: 164px !important;
  }

  /* Компактная панель «Фокус», чтобы не закрывать капсулу анимации */
  .focus-controls-wrapper {
    right: 12px !important;
  }

  .focus-controls-panel {
    min-width: 0;
    padding: 8px 10px;
  }

  .focus-controls-header {
    margin-bottom: 6px;
  }

  .focus-controls-header h3 {
    font-size: 14px;
  }

  .focus-control-label,
  .edges-control-label {
    font-size: 13px;
    gap: 6px;
  }

  .focus-control-label input[type='checkbox'],
  .edges-control-label input[type='checkbox'] {
    width: 16px;
    height: 16px;
  }
}

/* На очень узких экранах кнопки переносятся внутрь открытой панели */
@media (max-width: 364px) {
  .sidebar-drawer--open .sidebar-tab {
    position: absolute;
    top: 12px;
    right: 12px;
    align-self: auto;
    border-radius: 8px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
    z-index: 1;
  }

  .info-panel-drawer--open .info-panel-tab {
    position: absolute;
    top: 12px;
    right: 12px;
    align-self: auto;
    border-radius: 8px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
    z-index: 999;
  }
}
</style>
