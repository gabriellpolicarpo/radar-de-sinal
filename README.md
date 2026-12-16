# 📡 Radar de Sinal

**Veja as antenas de celular perto de qualquer endereço do Brasil, por operadora e tecnologia (2G a 5G), com uma nota estimada do sinal.**

**▶ Ver online: https://gabriellpolicarpo.github.io/radar-de-sinal/**

Digite um CEP ou endereço, use sua localização ou clique no mapa. O Radar mostra as antenas licenciadas pela Anatel ao redor, diz qual operadora deve funcionar melhor ali e quanto do estado já tem 5G.

> Quem vai alugar um apartamento, abrir um escritório ou mudar de cidade não tem como saber se o celular vai pegar. A Anatel publica onde ficam todas as antenas, mas num CSV de 1 GB que ninguém abre. O Radar transforma esse arquivo num mapa que qualquer pessoa usa em 10 segundos.

[![Radar de Sinal mostrando as antenas perto da QN 305 de Samambaia, com a nota de cada operadora](docs/capa.png)](https://gabriellpolicarpo.github.io/radar-de-sinal/?cep=72305200)

## O que ele faz

- **Busca por CEP, endereço, GPS ou clique no mapa**: usa o Google Maps quando há chave em `site/config.js`; sem chave, a AwesomeAPI dá a posição exata do CEP e o OpenStreetMap acha endereços
- **"Abrir no Google Maps" e Street View** em cada antena e no ponto buscado, para conferir o local
- **Mapa com as ~113 mil antenas do Brasil**, coloridas por operadora; as que têm 5G ganham borda branca
- **Nota do sinal de 0 a 10 por operadora**, com a distância da antena mais próxima, quantas existem no raio escolhido e quais tecnologias
- **Filtros** por tecnologia (2G/3G/4G/5G), operadora e raio (0,5 a 5 km)
- **Resumo do estado**: antenas por operadora e % com 5G
- **Link direto**: `?cep=70040010` ou `?q=Alto Paraíso de Goiás`
- **Dados atualizados sozinhos toda semana** por GitHub Actions

## Como funciona

```
Anatel (CSV 1 GB, 3,3 mi linhas)
        │  etl/processar.py  (pandas)
        ▼
uma linha por frequência  ──►  agrupa por operadora + coordenada  ──►  113 mil "sites"
        ▼
site/dados/{UF}.json  (13 MB no total, só o estado buscado é baixado)
        ▼
site/  (HTML + JS puro + Leaflet, sem build)  ──►  GitHub Pages
```

### A nota do sinal

É uma **estimativa**, não medição. Para cada operadora:

| Critério | Pontos |
|---|---|
| Antena mais próxima: até 300 m / 700 m / 1,5 km / 3 km / 6 km | 5 / 4,2 / 3 / 1,8 / 0,8 |
| Cada antena dentro do raio (até 6) | +0,45 |
| Tem 4G a até 1,5 km | +0,8 |
| Tem 5G a até 1,5 km | +1,5 |

Limite de 10. Prédios, relevo, potência e lotação da antena também influenciam o sinal real, e isso o modelo não enxerga.

## Rodando na sua máquina

```bash
pip install -r requirements.txt
python etl/processar.py          # baixa ~90 MB da Anatel e gera site/dados/
python -m http.server 8000 --directory site
# abra http://localhost:8000
```

`python etl/processar.py --sem-baixar` reaproveita o zip que já está em `dados/brutos/`.

## Publicando

1. Suba o repositório no GitHub.
2. Em **Settings → Pages**, escolha **Source: GitHub Actions**.
3. O workflow `publicar.yml` coloca o site no ar; o `atualizar-dados.yml` baixa os dados novos toda segunda.

## Fontes de dados

- [Anatel – Outorga e Licenciamento: Estações Licenciadas (SMP)](https://dados.gov.br/dados/conjuntos-dados/outorga-e-licenciamento---estaes-licenciadas), licença Creative Commons Attribution
- [AwesomeAPI CEP](https://docs.awesomeapi.com.br/api-cep) e [BrasilAPI](https://brasilapi.com.br) para CEP
- [Google Maps Geocoding](https://developers.google.com/maps/documentation/javascript/geocoding) (opcional, com chave)
- [OpenStreetMap / Nominatim](https://nominatim.org) para endereços e mapa

## Próximos passos

- [ ] Página por município com evolução do 5G ano a ano
- [ ] Mostrar no site as reclamações de sinal da Anatel por cidade (o script `etl/reclamacoes.py` já gera os dados em `dados/reclamacoes/`)
- [ ] Comparar dois endereços lado a lado
- [ ] Modelo de cobertura que leve em conta a faixa de frequência (700 MHz alcança mais longe que 3,5 GHz)

## Licença

Código sob MIT. Dados © Anatel, sob CC-BY.
