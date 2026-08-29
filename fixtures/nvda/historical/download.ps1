param(
  [string]$OutputRoot = ".",
  [switch]$Download
)

$sources = @(
  @{ Id = "doc_nvda_2024_10k"; Url = "https://www.sec.gov/Archives/edgar/data/1045810/000104581024000029/nvda-20240128.htm"; File = "sources/official/nvda/sec/10-k/nvda-20240128.htm" },
  @{ Id = "doc_tsmc_2024_annual_report"; Url = "https://investor.tsmc.com/sites/ir/annual-report/2024/2024%20Annual%20Report-E.pdf"; File = "sources/external/suppliers/tsmc-2024-annual-report.pdf" },
  @{ Id = "doc_microsoft_2024_annual_report"; Url = "https://www.microsoft.com/investor/reports/ar24/"; File = "sources/external/customers/microsoft-2024-annual-report.html" }
)

if (-not $Download) {
  Write-Output "Metadata-only fixture. Re-run with -Download to fetch official source files into the selected project root."
  $sources | ForEach-Object { Write-Output ("{0}: {1}" -f $_.Id, $_.Url) }
  exit 0
}

foreach ($source in $sources) {
  $destination = Join-Path $OutputRoot $source.File
  $parent = Split-Path -Parent $destination
  New-Item -ItemType Directory -Force -Path $parent | Out-Null
  Invoke-WebRequest -Uri $source.Url -OutFile $destination
  Write-Output ("Downloaded {0} to {1}" -f $source.Id, $destination)
}
