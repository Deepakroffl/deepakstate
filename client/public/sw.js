self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(data.title || 'DeepakState', { body: data.body, data: { link: data.link }, icon: '/favicon.svg' }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = event.notification.data?.link || '/notifications';
  if (link.startsWith('/') && !link.startsWith('//')) event.waitUntil(self.clients.openWindow(link));
});
