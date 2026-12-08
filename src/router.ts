import { createRouter, createWebHashHistory } from 'vue-router';

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'dashboard', component: () => import('./views/Dashboard.vue') },
    { path: '/projects', name: 'projects', component: () => import('./views/ProjectList.vue') },
    { path: '/projects/:projectId', name: 'workbench', component: () => import('./views/Workbench.vue'), props: true },
    { path: '/projects/:projectId/editor/:pageId?', name: 'editor', component: () => import('./views/Editor.vue'), props: true },
    { path: '/projects/:projectId/versions/:entryType?/:entryId?', name: 'versions', component: () => import('./views/Versions.vue'), props: true },
    { path: '/projects/:projectId/releases/:releaseId?', name: 'releases', component: () => import('./views/Releases.vue'), props: true },
    { path: '/projects/:projectId/memory', name: 'memory', component: () => import('./views/MemoryView.vue'), props: true },
    { path: '/projects/:projectId/timeline', name: 'timeline', component: () => import('./views/TimelineView.vue'), props: true },
    { path: '/knowledge', name: 'knowledge', component: () => import('./views/Knowledge.vue') },
    { path: '/plugins', name: 'plugins', component: () => import('./views/Plugins.vue') },
    { path: '/settings', name: 'settings', component: () => import('./views/Settings.vue') },
    { path: '/share/:releaseId', name: 'share', component: () => import('./views/ShareView.vue'), props: true },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ],
  scrollBehavior() {
    return { top: 0 };
  }
});
