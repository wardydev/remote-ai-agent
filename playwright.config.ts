import{defineConfig,devices}from'@playwright/test';
export default defineConfig({
 testDir:'./e2e',testMatch:'**/*.e2e.ts',fullyParallel:false,workers:1,timeout:30000,
 use:{baseURL:'http://127.0.0.1:4011',trace:'retain-on-failure'},
 projects:[{name:'mobile',use:{...devices['iPhone 13'],defaultBrowserType:'chromium'}},{name:'desktop',use:{...devices['Desktop Chrome']}}],
 webServer:{command:'MINI_PREVIEW_BACKEND=https://example.invalid MINI_PREVIEW_PORT=4011 node --import tsx scripts/mini-preview.ts',url:'http://127.0.0.1:4011/mini-app',reuseExistingServer:false,timeout:20000},
});
