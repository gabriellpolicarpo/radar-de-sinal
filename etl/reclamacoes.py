"""
Radar de Sinal - reclamações de telefonia móvel (Anatel)

Lê a base de reclamações de consumidores da Anatel, fica só com telefonia
móvel (SMP pré e pós) e calcula, por município e operadora:
  - reclamações de SINAL/REDE nos últimos 12 meses
  - total de reclamações nos últimos 12 meses (todos os assuntos)
  - reclamações de sinal nos 12 meses anteriores (para ver a tendência)
  - os problemas de sinal mais citados

Gera dados/reclamacoes/{UF}.json (fica fora do site; serve para análise).

Uso:
    python etl/reclamacoes.py            # baixa (se precisar) e processa
    python etl/reclamacoes.py --sem-baixar
"""

from __future__ import annotations

import argparse
import json
import sys
import unicodedata
import urllib.request
import zipfile
from pathlib import Path

import pandas as pd

URL = "https://www.anatel.gov.br/dadosabertos/paineis_de_dados/consumidor/consumidor_reclamacoes.zip"
ARQUIVO = "consumidor_reclamacoes/reclamacoes_contexto.csv"

RAIZ = Path(__file__).resolve().parent.parent
ZIP = RAIZ / "dados" / "brutos" / "consumidor_reclamacoes.zip"
SAIDA = RAIZ / "dados" / "reclamacoes"

# Problemas que indicam falha de rede/sinal (assunto "Qualidade, funcionamento e reparo")
PROBLEMAS_SINAL = {
    "Sem conexão de dados",
    "Linha muda ou sem sinal",
    "Dificuldade de completamento de chamada",
    "Interrupção do serviço em um bairro, localidade, região geográfica",
    "Queda de conexão de dados",
    "Lentidão ou velocidade reduzida de conexão",
    "Dificuldade de recebimento de chamada",
    "Falha ou ruídos na chamada",
    "Queda de chamada",
}

PRINCIPAIS = {"VIVO", "CLARO", "TIM", "OI", "ALGAR", "BRISANET"}


def chave_cidade(nome: str) -> str:
    """'São João d'Aliança' -> 'sao joao d alianca' (para casar com o geocodificador)."""
    s = unicodedata.normalize("NFKD", str(nome)).encode("ascii", "ignore").decode().lower()
    return " ".join("".join(c if c.isalnum() else " " for c in s).split())


def baixar() -> None:
    ZIP.parent.mkdir(parents=True, exist_ok=True)
    print(f"Baixando {URL} ...")
    req = urllib.request.Request(URL, headers={"User-Agent": "radar-de-sinal/1.0"})
    with urllib.request.urlopen(req, timeout=1800) as r, open(ZIP, "wb") as f:
        while bloco := r.read(1 << 20):
            f.write(bloco)


def ler() -> pd.DataFrame:
    cols = ["SOLICITAÇÕES", "AnoMês", "UF", "Cidade", "TipoAtendimento", "Serviço", "Marca", "Problema"]
    partes = []
    with zipfile.ZipFile(ZIP) as z, z.open(ARQUIVO) as f:
        for i, c in enumerate(pd.read_csv(f, sep=";", encoding="utf-8-sig", dtype=str, usecols=cols,
                                           chunksize=1_000_000, on_bad_lines="skip"), 1):
            c = c[c["Serviço"].str.startswith("SMP", na=False) & (c["TipoAtendimento"] == "Reclamação")]
            partes.append(c.drop(columns=["Serviço", "TipoAtendimento"]))
            print(f"  bloco {i}")
    d = pd.concat(partes, ignore_index=True)
    d["n"] = pd.to_numeric(d["SOLICITAÇÕES"], errors="coerce").fillna(1).astype(int)
    d["Marca"] = d["Marca"].fillna("").str.strip().str.upper()
    d = d[d["Marca"].isin(PRINCIPAIS)]
    d["sinal"] = d["Problema"].isin(PROBLEMAS_SINAL)
    return d


def meses_anteriores(ultimo: str, n: int) -> str:
    ano, mes = map(int, ultimo.split("-"))
    total = ano * 12 + (mes - 1) - n
    return f"{total // 12:04d}-{total % 12 + 1:02d}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sem-baixar", action="store_true")
    args = ap.parse_args()
    if not args.sem_baixar or not ZIP.exists():
        baixar()

    d = ler()
    fim = d["AnoMês"].max()
    ini = meses_anteriores(fim, 11)        # últimos 12 meses: ini..fim
    ini_ant = meses_anteriores(fim, 23)    # 12 meses anteriores: ini_ant..(ini-1)
    print(f"Período: {ini} a {fim} (comparando com {ini_ant} a {meses_anteriores(fim, 12)})")

    atual = d[d["AnoMês"] >= ini]
    anterior = d[(d["AnoMês"] >= ini_ant) & (d["AnoMês"] < ini)]

    SAIDA.mkdir(parents=True, exist_ok=True)
    for uf, du in atual.groupby("UF"):
        if not isinstance(uf, str) or len(uf) != 2:
            continue
        da = anterior[anterior["UF"] == uf]

        media = {}
        for op, g in du.groupby("Marca"):
            media[op] = {"sinal": int(g.loc[g["sinal"], "n"].sum()), "total": int(g["n"].sum())}

        total = du.groupby(["Cidade", "Marca"])["n"].sum()
        sinal = du[du["sinal"]].groupby(["Cidade", "Marca"])["n"].sum()
        sinal_ant = da[da["sinal"]].groupby(["Cidade", "Marca"])["n"].sum()
        probs = du[du["sinal"]].groupby(["Cidade", "Marca", "Problema"])["n"].sum()

        municipios: dict[str, dict] = {}
        for (cidade, op), tot in total.items():
            m = municipios.setdefault(chave_cidade(cidade), {"nome": cidade, "ops": {}})
            top = []
            if (cidade, op) in sinal.index:
                p = probs.loc[(cidade, op)].sort_values(ascending=False).head(3)
                top = [[k, int(v)] for k, v in p.items()]
            m["ops"][op] = {
                "sinal": int(sinal.get((cidade, op), 0)),
                "total": int(tot),
                "sinal_ant": int(sinal_ant.get((cidade, op), 0)),
                "top": top,
            }

        saida = {"uf": uf, "periodo": [ini, fim], "periodo_ant": [ini_ant, meses_anteriores(fim, 12)],
                 "media_uf": media, "municipios": municipios}
        (SAIDA / f"{uf}.json").write_text(json.dumps(saida, ensure_ascii=False, separators=(",", ":")),
                                         encoding="utf-8")
        print(f"  {uf}: {len(municipios)} municípios")
    print("Pronto.")


if __name__ == "__main__":
    sys.exit(main())
