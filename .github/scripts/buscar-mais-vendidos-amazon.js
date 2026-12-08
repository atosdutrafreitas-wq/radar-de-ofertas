// Fallback: so roda se NADA foi publicado hoje (nem manual, nem link avulso). Pega os 10
// mais vendidos da pagina publica da Amazon (gratis, sem chave de API, testado sem bloqueio)
// e joga em fila/ — o processar-fila.js de sempre (roda a cada 15min) e quem publica de
// verdade, buscando titulo/foto de cada um sozinho (ver enriquecerAmazon la).
//
// So Amazon por enquanto: Mercado Livre bloqueia esse tipo de acesso (pagina de "trafego
// suspeito", confirmado em 2026-12-08) e Shopee usa protecao anti-robo (Datadome) que nem
// carrega o preco sem navegador de verdade — nenhuma das duas tem um jeito gratuito e
// confiavel de automatizar isso ainda.
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const FILA_DIR = path.join(REPO, 'fila');
const INDEX_PATH = path.join(REPO, 'index.html');
const HISTORICO_PATH = path.join(REPO, 'historico.md');

const TAG_AFILIADO = 'radardeof0ecb-20'; // ID de associado da Amazon do Atos — publico, nao e segredo
const QTD_ALVO = 10;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

function hoje() {
  return new Date().toISOString().slice(0, 10);
}

function jaPublicouHoje() {
  if (!fs.existsSync(HISTORICO_PATH)) return false;
  const historico = fs.readFileSync(HISTORICO_PATH, 'utf8');
  const regex = new RegExp(`^- ${hoje()}:.*publicados`, 'm');
  return regex.test(historico);
}

// Categoria aproximada pela secao do "mais vendidos" de onde o produto veio — a pagina
// mistura varias categorias na mesma lista, isso so evita jogar tudo em "casa".
function categoriaPorHref(href) {
  if (/amazon-devices|electronics|informatica|computer/i.test(href)) return 'tech';
  if (/beauty|beleza/i.test(href)) return 'beleza';
  if (/baby|bebe/i.test(href)) return 'bebe';
  return 'casa';
}

function asinsJaPublicados() {
  if (!fs.existsSync(INDEX_PATH)) return new Set();
  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const asins = [...html.matchAll(/\/dp\/([A-Z0-9]{10})/g)].map(m => m[1]);
  return new Set(asins);
}

async function main() {
  if (jaPublicouHoje()) {
    console.log(`Já saiu publicação orgânica ou manual hoje (${hoje()}) — não precisa do fallback dos mais vendidos.`);
    return;
  }

  let html;
  try {
    const resp = await fetch('https://www.amazon.com.br/gp/bestsellers', {
      headers: { 'user-agent': USER_AGENT, 'accept-language': 'pt-BR,pt;q=0.9' },
      signal: AbortSignal.timeout(15000)
    });
    if (!resp.ok) throw new Error(`status ${resp.status}`);
    html = await resp.text();
  } catch (e) {
    console.log(`Não deu pra acessar a lista de mais vendidos da Amazon agora (${e.message}) — tenta de novo na próxima execução.`);
    return;
  }

  const encontrados = [...html.matchAll(/href="(\/[^"]*\/dp\/([A-Z0-9]{10})[^"]*)"/g)];
  if (!encontrados.length) {
    // Pagina veio curta/bloqueada (ja aconteceu em teste local com varias requisicoes
    // seguidas) — 1x/dia de verdade nao deve repetir isso, mas se repetir, so tenta de novo
    // amanha em vez de arriscar publicar algo errado com pagina incompleta.
    console.log(`Página de mais vendidos veio vazia/incompleta (${html.length} bytes) — provável bloqueio temporário. Tenta de novo amanhã.`);
    return;
  }

  const jaTem = asinsJaPublicados();
  const vistos = new Set();
  const candidatos = [];
  for (const [, href, asin] of encontrados) {
    if (vistos.has(asin) || jaTem.has(asin)) continue;
    vistos.add(asin);
    candidatos.push({ asin, categoria: categoriaPorHref(href) });
    if (candidatos.length >= QTD_ALVO) break;
  }

  if (!candidatos.length) {
    console.log(`Encontrados ${vistos.size} produto(s) na lista, mas todos já tinham sido publicados antes — nada novo pra adicionar hoje.`);
    return;
  }

  fs.mkdirSync(FILA_DIR, { recursive: true });
  const agora = new Date().toISOString();
  candidatos.forEach((c, i) => {
    const nomeArquivo = `${agora.replace(/[:.]/g, '-')}-amazon-mais-vendido-${i + 1}.json`;
    const item = {
      link: `https://www.amazon.com.br/dp/${c.asin}?tag=${TAG_AFILIADO}`,
      plataforma: 'Amazon',
      categoria: c.categoria,
      alta: true, // vem da lista de mais vendidos — marca pro filtro "Em Alta" do site
      criado_em: agora
    };
    fs.writeFileSync(path.join(FILA_DIR, nomeArquivo), JSON.stringify(item, null, 2) + '\n');
  });

  console.log(`${candidatos.length} produto(s) novo(s) da lista de mais vendidos da Amazon adicionado(s) à fila — título e foto são buscados sozinhos na próxima execução do processar-fila.`);
}

main().catch(e => {
  console.error('Falha ao buscar mais vendidos da Amazon:', e);
  process.exit(1);
});
