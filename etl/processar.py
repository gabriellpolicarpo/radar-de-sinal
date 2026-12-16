"""
Radar de Sinal - ETL

Baixa a base de estações do Serviço Móvel Pessoal (SMP) da Anatel,
agrupa as linhas (uma por frequência) em "sites" (uma antena de uma operadora
num ponto) e gera um JSON compacto por UF para o site estático.

Uso:
    python etl/processar.py            # baixa (se precisar) e processa
    python etl/processar.py --sem-baixar
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
import zipfile
from datetime import date
from pathlib import Path

import pandas as pd

URL = "https://www.anatel.gov.br/dadosabertos/paineis_de_dados/outorga_e_licenciamento/estacoes_smp.zip"

RAIZ = Path(__file__).resolve().parent.parent
BRUTOS = RAIZ / "dados" / "brutos"
SAIDA = RAIZ / "site" / "dados"
ZIP = BRUTOS / "estacoes_smp.zip"

COLUNAS = {
    "Número Estação": "estacao",
    "Latitude decimal": "lat",
    "Longitude decimal": "lon",
    "Empresa Estação": "op",
    "Geração": "geracao",
    "Faixa Estação": "faixa",
    "EnderecoEstacao": "endereco",
    "EndBairro": "bairro",
    "Cep": "cep",
    "Município-UF": "municipio",
    "UF": "uf",
    "Data Primeiro Licenciamento": "primeiro",
    "Situacao": "situacao",
}

# Bits das tecnologias: 1=2G, 2=3G, 4=4G, 8=5G
BITS = {"2G": 1, "3G": 2, "4G": 4, "5G": 8}

# Nomes de operadoras normalizados (a base às vezes traz variações)
OPERADORAS = {
    "VIVO": "VIVO",
    "CLARO": "CLARO",
    "TIM": "TIM",
    "OI": "OI",
    "ALGAR": "ALGAR",
    "SERCOMTEL": "SERCOMTEL",
    "BRISANET": "BRISANET",
    "UNIFIQUE": "UNIFIQUE",
}


def baixar() -> None:
    BRUTOS.mkdir(parents=True, exist_ok=True)
    print(f"Baixando {URL} ...")
    req = urllib.request.Request(URL, headers={"User-Agent": "radar-de-sinal/1.0"})
    with urllib.request.urlopen(req, timeout=600) as r, open(ZIP, "wb") as f:
        while bloco := r.read(1 << 20):
            f.write(bloco)
    print(f"OK: {ZIP.stat().st_size / 1e6:.1f} MB")


def normalizar_op(nome: str) -> str:
    nome = (nome or "").strip().upper()
    for chave, valor in OPERADORAS.items():
        if nome.startswith(chave):
            return valor
    return nome or "OUTRA"


def ler_csv() -> pd.DataFrame:
    with zipfile.ZipFile(ZIP) as z:
        nome = next(n for n in z.namelist() if n.lower().endswith(".csv"))
        print(f"Lendo {nome} ...")
        partes = []
        with z.open(nome) as f:
            leitor = pd.read_csv(
                f,
                sep=";",
                encoding="utf-8-sig",
                usecols=list(COLUNAS),
                dtype=str,
                chunksize=500_000,
                on_bad_lines="skip",
            )
            for i, parte in enumerate(leitor, 1):
                parte = parte.rename(columns=COLUNAS)
                parte = parte[parte["situacao"].fillna("").str.startswith("Licenciada")]
                partes.append(parte.drop(columns="situacao"))
                print(f"  bloco {i}: {sum(len(p) for p in partes):,} linhas licenciadas")
    return pd.concat(partes, ignore_index=True)


def agrupar(df: pd.DataFrame) -> pd.DataFrame:
    df["lat"] = pd.to_numeric(df["lat"], errors="coerce").round(5)
    df["lon"] = pd.to_numeric(df["lon"], errors="coerce").round(5)
    df = df.dropna(subset=["lat", "lon"])
    # descarta coordenadas fora do Brasil
    df = df[df["lat"].between(-34, 6) & df["lon"].between(-75, -28)]
    df["op"] = df["op"].map(normalizar_op)
    df["bit"] = df["geracao"].map(BITS).fillna(0).astype(int)
    df["ano"] = pd.to_numeric(df["primeiro"].str[-4:], errors="coerce")
    df["municipio"] = df["municipio"].fillna("").str.replace(r"\s*-\s*[A-Z]{2}$", "", regex=True)
    df["faixa"] = df["faixa"].fillna("").str.strip()

    chave = ["uf", "op", "lat", "lon"]

    # tecnologias: soma dos bits distintos de cada site
    tec = df[chave + ["bit"]].drop_duplicates().groupby(chave)["bit"].sum().rename("tec")

    # faixas distintas, em ordem numérica
    fx = df.loc[df["faixa"] != "", chave + ["faixa"]].drop_duplicates()
    fx["n"] = pd.to_numeric(fx["faixa"], errors="coerce")
    fx = fx.sort_values("n").groupby(chave)["faixa"].agg("|".join).rename("faixas")

    df["municipio"] = df["municipio"].replace("", pd.NA)
    info = df.groupby(chave).agg(
        endereco=("endereco", "first"),
        bairro=("bairro", "first"),
        cep=("cep", "first"),
        municipio=("municipio", "first"),
        ano=("ano", "min"),
    )
    sites = info.join(tec).join(fx).reset_index()
    sites["faixas"] = sites["faixas"].fillna("")
    sites["municipio"] = sites["municipio"].fillna("")
    sites["ano"] = sites["ano"].map(lambda a: "" if pd.isna(a) else str(int(a)))
    sites["tec"] = sites["tec"].astype(int)
    return sites


def exportar(sites: pd.DataFrame) -> None:
    SAIDA.mkdir(parents=True, exist_ok=True)
    resumo = {"atualizado_em": date.today().isoformat(), "fonte": URL, "ufs": {}}

    for uf, grupo in sites.groupby("uf"):
        if not isinstance(uf, str) or len(uf) != 2:
            continue
        ops = sorted(grupo["op"].unique())
        idx = {o: i for i, o in enumerate(ops)}
        linhas = [
            [
                r.lat,
                r.lon,
                idx[r.op],
                r.tec,
                r.faixas,
                r.endereco.title() if isinstance(r.endereco, str) else "",
                r.bairro.title() if isinstance(r.bairro, str) else "",
                r.municipio,
                r.ano,
            ]
            for r in grupo.itertuples(index=False)
        ]
        dados = {
            "uf": uf,
            "campos": ["lat", "lon", "op", "tec", "faixas", "endereco", "bairro", "municipio", "ano"],
            "operadoras": ops,
            "sites": linhas,
        }
        (SAIDA / f"{uf}.json").write_text(
            json.dumps(dados, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )
        por_op = grupo.groupby("op").agg(
            sites=("tec", "size"), com5g=("tec", lambda s: int((s & 8 > 0).sum()))
        )
        resumo["ufs"][uf] = {
            "sites": int(len(grupo)),
            "com5g": int((grupo["tec"] & 8 > 0).sum()),
            "operadoras": {o: {"sites": int(v.sites), "com5g": int(v.com5g)} for o, v in por_op.iterrows()},
        }
        print(f"  {uf}: {len(grupo):,} sites")

    (SAIDA / "resumo.json").write_text(
        json.dumps(resumo, ensure_ascii=False, indent=1), encoding="utf-8"
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sem-baixar", action="store_true", help="usa o zip que já está em dados/brutos")
    args = ap.parse_args()

    if not args.sem_baixar or not ZIP.exists():
        baixar()
    df = ler_csv()
    print(f"Agrupando {len(df):,} linhas ...")
    sites = agrupar(df)
    print(f"{len(sites):,} sites. Exportando por UF ...")
    exportar(sites)
    print("Pronto.")


if __name__ == "__main__":
    sys.exit(main())
