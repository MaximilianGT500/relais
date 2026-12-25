{
  const root = document.documentElement
  const system = matchMedia('(prefers-color-scheme: light)')
  const chosen = () => {
    try {
      return localStorage.getItem('relais.theme') ?? 'dark'
    } catch {
      return 'dark'
    }
  }
  const apply = () => {
    const choice = chosen()
    const light = choice === 'light' || (choice === 'system' && system.matches)
    root.dataset.theme = light ? 'light' : 'dark'
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', root.dataset.theme)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#ffffff' : '#000000')
  }
  apply()
  system.addEventListener('change', apply)
  addEventListener('storage', apply)
  addEventListener('relais-theme', apply)
}
