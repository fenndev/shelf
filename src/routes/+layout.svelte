<script>
  import '../app.css';
  import { page } from '$app/state';
  let { children } = $props();
  let dark = $state(false);
  $effect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => { dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : media.matches; };
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  });
  function toggle() {
    dark = !dark;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  }
  const nav = [['/', 'Search'], ['/like', 'Find More Like It'], ['/series', 'Series'], ['/saved', 'Saved'], ['/banned', 'Banned Books'], ['/libraries', 'Libraries']];
</script>

<svelte:head><title>Shelf — ebook search at your library</title></svelte:head>

<!-- solid, not backdrop-blur: a blurred sticky header is re-blurred on every scroll frame, which stutters on phones -->
<header class="sticky top-0 z-40 border-b border-rule bg-paper">
  <div class="mx-auto flex min-h-14 max-w-[1400px] flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 sm:flex-nowrap sm:gap-4 sm:px-4 sm:py-0">
    <a href="/" class="flex items-center gap-2 font-semibold tracking-tight" aria-label="Shelf home">
      <svg viewBox="0 0 32 32" class="h-7 w-7"><rect width="32" height="32" rx="7" fill="var(--ink)"/><path d="M8 24V9h4v15zM14 24V6h4v18zM20 24V11h4l1 13z" fill="var(--paper)"/><rect x="6" y="24" width="20" height="2" fill="var(--stamp)"/></svg>
      <span class="hidden text-lg sm:inline">Shelf</span>
    </a>
    <nav aria-label="Main" class="order-last flex w-full flex-wrap items-center justify-center gap-0.5 text-sm sm:justify-start sm:order-none sm:ml-2 sm:w-auto sm:flex-nowrap sm:gap-1">
      {#each nav as [href, label] (href)}
        <a {href} class="rounded-md px-2.5 py-2 transition sm:px-3 sm:py-1.5 hover:bg-card {(href === '/' ? page.url.pathname === '/' || page.url.pathname.startsWith('/book') || page.url.pathname.startsWith('/author') : page.url.pathname.startsWith(href)) ? 'bg-card font-semibold' : 'text-ink2'}">{label}</a>
      {/each}
    </nav>
    <div class="ml-auto flex items-center gap-2">
      <button onclick={toggle} class="grid h-7 w-7 place-items-center rounded-[6px] bg-ink text-paper transition hover:opacity-85" aria-label="Toggle dark mode" aria-pressed={dark}>
        {#if dark}<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
        {:else}<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z"/></svg>{/if}
      </button>
    </div>
  </div>
</header>

<main class="mx-auto max-w-[1400px] px-4 pb-24 pt-5">{@render children()}</main>

<footer class="border-t border-rule py-6 text-center text-xs text-ink2">
  Data from public OverDrive / Libby catalogs. Availability is a crawl snapshot — open a book for live status.
</footer>
