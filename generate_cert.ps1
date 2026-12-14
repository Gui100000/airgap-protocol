param(
    [string]$OutputDir,
    [SecureString]$Passphrase
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $baseDir = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME '.local/share' }
    $OutputDir = Join-Path (Join-Path $baseDir 'airgap-protocol') 'certs'
}

$repoRoot = [System.IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\', '/')
$resolvedOutputDir = [System.IO.Path]::GetFullPath($OutputDir).TrimEnd('\', '/')
$comparison = [System.StringComparison]::OrdinalIgnoreCase
if ($resolvedOutputDir.Equals($repoRoot, $comparison) -or
    $resolvedOutputDir.StartsWith($repoRoot + [System.IO.Path]::DirectorySeparatorChar, $comparison) -or
    $resolvedOutputDir.StartsWith($repoRoot + [System.IO.Path]::AltDirectorySeparatorChar, $comparison)) {
    throw "OutputDir ('$resolvedOutputDir') must be outside the repository/web root ('$repoRoot')."
}

if (-not $Passphrase) {
    $Passphrase = Read-Host -AsSecureString -Prompt 'Enter passphrase to protect cert.pfx'
}

New-Item -ItemType Directory -Path $resolvedOutputDir -Force | Out-Null

$rsa = [System.Security.Cryptography.RSA]::Create(2048)
$req = New-Object System.Security.Cryptography.X509Certificates.CertificateRequest(
    'CN=localhost, O=AirGap Protocol',
    $rsa,
    [System.Security.Cryptography.HashAlgorithmName]::SHA256,
    [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
)
$san = New-Object System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder
$san.AddDnsName('localhost')
$san.AddIpAddress([System.Net.IPAddress]::Parse('127.0.0.1'))
$req.CertificateExtensions.Add($san.Build())

$cert = $req.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1), [DateTimeOffset]::Now.AddYears(5))
$pfxPath = Join-Path $resolvedOutputDir 'cert.pfx'
$certPath = Join-Path $resolvedOutputDir 'cert.crt'
$keyPath = Join-Path $resolvedOutputDir 'key.key'

$pfxBytes = $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $Passphrase)
[System.IO.File]::WriteAllBytes($pfxPath, $pfxBytes)

# Also export PEM certificate and private key if supported
$certPem = "-----BEGIN CERTIFICATE-----`n" + [Convert]::ToBase64String($cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert), 'InsertLineBreaks') + "`n-----END CERTIFICATE-----`n"
[System.IO.File]::WriteAllText($certPath, $certPem)

$keyBytes = $rsa.ExportPkcs8PrivateKey()
$keyPem = "-----BEGIN PRIVATE KEY-----`n" + [Convert]::ToBase64String($keyBytes, 'InsertLineBreaks') + "`n-----END PRIVATE KEY-----`n"
[System.IO.File]::WriteAllText($keyPath, $keyPem)

Write-Host "Certificates generated successfully in '$resolvedOutputDir':"
Write-Host "  PFX: $pfxPath"
Write-Host "  CRT: $certPath"
Write-Host "  KEY: $keyPath"
Write-Host ""
Write-Host "To run server.js with HTTPS, set either:"
Write-Host "  TLS_PFX_PATH='$pfxPath' and TLS_PFX_PASSPHRASE='<your-passphrase>'"
Write-Host "or:"
Write-Host "  TLS_CERT_PATH='$certPath' and TLS_KEY_PATH='$keyPath'"
