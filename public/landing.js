(() => {
  const originInput = document.getElementById('originInput');
  const copyButton = document.getElementById('copyOrigin');
  const copyHint = document.getElementById('copyHint');
  const statusPill = document.getElementById('statusPill');
  const statusText = document.getElementById('statusText');

  const currentOrigin = window.location.origin;
  if (originInput) originInput.value = currentOrigin;

  if (copyButton && originInput) {
    copyButton.addEventListener('click', async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(currentOrigin);
        } else {
          originInput.select();
          document.execCommand('copy');
        }
        if (copyHint) copyHint.textContent = '已复制服务器地址，可粘贴到 Windows 或 Android 客户端。';
      } catch {
        originInput.select();
        if (copyHint) copyHint.textContent = '请按 Ctrl+C 复制上方地址。';
      }
    });
  }

  fetch('/api/status', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))))
    .then((data) => {
      if (!statusPill || !statusText) return;
      if (data.bootstrapRequired) {
        statusPill.dataset.state = 'bootstrap';
        statusText.textContent = '服务在线 · 待初始化管理员账号';
      } else {
        statusPill.dataset.state = 'ready';
        statusText.textContent = '服务在线 · 已就绪，可通过客户端连接';
      }
    })
    .catch(() => {
      if (!statusPill || !statusText) return;
      statusPill.dataset.state = 'error';
      statusText.textContent = '暂时无法读取状态接口，请稍后刷新';
    });
})();
