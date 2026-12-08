// Roda 1x/dia: visita o link de cada oferta publicada e remove as que derem claramente
// "pagina nao existe" (404/410). Nao tenta confirmar se o preco mudou ou se a promocao
// acabou — scraping de preco real ja travou antes (ver historico.md, item do Mercado
// Livre em 2026-07-13, 403 do proxy de saida) e um falso positivo apagaria oferta boa.
// Por isso: so apaga em sinal inequivoco de link morto; erro de rede/bloqueio so loga.
const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

const REPO = path.resolve(__dirname, '..', '..');
const INDEX_PATH = path.join(REPO, 'index.html');
const HISTORICO_PATH = path.join(REPO, 'historico.md');

const TIMEOUT_MS = 15000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

function hoje() {
  return new Date().toISOString().slice(0, 10);
}

function logHistorico(msg) {
  const atual = fs.readFileSync(HISTORICO_PATH, 'utf8');
  const entrada = `\n- ${hoje()}: ${msg}\n`;
  fs.writeFileSync(HISTORICO_PATH, atual.replace(/# Histórico\r?\n/, m => m + entrada));
}

// Devolve 'morto' (apaga), 'vivo' (mantem) ou 'inconclusivo' (mantem, so avisa).
async function checarLink(link) {
  try {
    const resp = await fetch(link, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'user-agent': USER_AGENT, 'accept-language': 'pt-BR,pt;q=0.9' },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (resp.status === 404 || resp.status === 410) return 'morto';
    if (!resp.ok) return 'inconclusivo'; // 403/429/5xx etc. — bloqueio, nao prova que a oferta acabou
    return 'vivo';
  } catch (e) {
    return 'inconclusivo'; // timeout, DNS, rede — nunca apaga por erro de infraestrutura
  }
}

async function main() {
  const $ = cheerio.load(fs.readFileSync(INDEX_PATH, 'utf8'), { decodeEntities: false });
  const $grid = $('#grid');
  const cards = $grid.find('.card[data-link]').toArray();

  if (!cards.length) {
    console.log('Nenhuma oferta publicada pra checar.');
    return;
  }

  const mortos = [];
  const inconclusivos = [];

  for (const el of cards) {
    const $el = $(el);
    const link = $el.attr('data-link');
    const titulo = $el.find('h3').first().text() || link;
    const status = await checarLink(link);
    console.log(`${status.toUpperCase()}: ${titulo} (${link})`);
    if (status === 'morto') {
      mortos.push(titulo);
      $el.remove();
    } else if (status === 'inconclusivo') {
      inconclusivos.push(titulo);
    }
    // Espaca as checagens pra nao parecer um ataque de requisicoes nos sites.
    await new Promise(r => setTimeout(r, 2000));
  }

  if (!mortos.length) {
    console.log('Nenhum link morto encontrado.' + (inconclusivos.length ? ` ${inconclusivos.length} inconclusivo(s) (bloqueio/timeout) — mantidos.` : ''));
    return;
  }

  fs.writeFileSync(INDEX_PATH, $.html());
  let msg = `checagem diária de links: removido(s) ${mortos.length} com link morto (404): ${mortos.join(', ')}.`;
  if (inconclusivos.length) msg += ` ${inconclusivos.length} inconclusivo(s) (bloqueio/timeout, mantido(s) pra evitar falso positivo): ${inconclusivos.join(', ')}.`;
  logHistorico(msg);
}

main().catch(e => {
  console.error('Falha ao checar links:', e);
  process.exit(1);
});
