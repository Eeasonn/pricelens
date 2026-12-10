import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import HotspotMap from './components/HotspotMap.vue';
import MotionDemo from './components/MotionDemo.vue';
import OrderMatrix from './components/OrderMatrix.vue';
import EdgeCaseTable from './components/EdgeCaseTable.vue';
import LiveTryLink from './components/LiveTryLink.vue';
import MermaidDiagram from './components/MermaidDiagram.vue';
import SpecMeta from './components/SpecMeta.vue';
import MediaGallery from './components/MediaGallery.vue';
import './custom.css';

const theme: Theme = {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('HotspotMap', HotspotMap);
    app.component('MotionDemo', MotionDemo);
    app.component('OrderMatrix', OrderMatrix);
    app.component('EdgeCaseTable', EdgeCaseTable);
    app.component('LiveTryLink', LiveTryLink);
    app.component('MermaidDiagram', MermaidDiagram);
    app.component('SpecMeta', SpecMeta);
    app.component('MediaGallery', MediaGallery);
  },
};

export default theme;
