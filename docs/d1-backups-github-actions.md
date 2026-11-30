# Backups de Cloudflare D1 mediante GitHub Actions

El workflow `.github/workflows/d1-backup.yml` exporta diariamente la base remota
`red-contactos-db` a las 03:00 UTC (00:00 de Argentina) y también permite una
ejecución manual mediante `workflow_dispatch`.

## Secrets y variables de GitHub

En **Settings → Secrets and variables → Actions** configurar:

### Secret

`CLOUDFLARE_API_TOKEN`

Token de Cloudflare limitado a la cuenta productiva y al permiso mínimo de
lectura/exportación de D1. La documentación de Cloudflare define `D1 Read` como
acceso de lectura a D1 y `D1 Edit` como acceso de escritura; comenzar con
`D1 Read` y no agregar `D1 Edit`. Si el endpoint de exportación rechazara ese
permiso, ampliar solamente lo mínimo necesario después de una prueba controlada.

### Secret adicional para cifrado

`BACKUP_ENCRYPTION_KEY`

Passphrase fuerte, generada y conservada en un gestor de contraseñas del
cliente. No existe forma de recuperar esta passphrase desde GitHub. Si se
pierde, los artifacts cifrados no podrán restaurarse.

### Variable

`CLOUDFLARE_ACCOUNT_ID`

ID de la cuenta Cloudflare que contiene `red-contactos-db`. No es una
credencial, pero se mantiene como variable para no hardcodearlo en el workflow.

GitHub cifra los secrets al recibirlos y solo los inyecta cuando el workflow
los referencia; aun así, no deben imprimirse ni pasarse como argumentos visibles
de comandos. [GitHub Secrets](https://docs.github.com/en/actions/concepts/security/secrets)

## Cifrado de artifacts

El workflow no sube el SQL en texto plano. Durante el job:

1. Wrangler genera temporalmente el SQL.
2. Se valida que no esté vacío y que contenga tablas esperadas.
3. Se calcula SHA-256 del SQL original.
4. Se cifra con GPG y AES-256.
5. Se elimina el SQL original antes de subir el artifact.
6. Se suben únicamente el archivo `.sql.gpg` y el manifiesto JSON.

El manifiesto contiene tamaño y hash del SQL original y del archivo cifrado,
pero no contiene datos de la base ni la passphrase.

El repositorio privado reduce la exposición, pero los artifacts siguen siendo
accesibles para quienes tengan acceso de lectura al repositorio. El cifrado
adicional protege contra una descarga accidental o un acceso de lectura que no
conozca la passphrase. GitHub permite definir retención por artifact; el valor
no puede superar el máximo configurado en repositorio u organización.
[Artifacts](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/storing-and-sharing-data-from-a-workflow)

## Primera ejecución manual

Después de revisar y publicar el workflow:

1. Abrir **Actions → Backup Cloudflare D1**.
2. Seleccionar **Run workflow**.
3. Elegir la rama `main`.
4. Ejecutar una sola vez.
5. Confirmar que el job termina correctamente.
6. Abrir el artifact generado y descargarlo.

El workflow también ejecutará automáticamente todos los días a las 03:00 UTC
(00:00 de Argentina). Cada artifact conserva el backup cifrado y su manifiesto
durante 90 días; GitHub elimina automáticamente los artifacts cuando vencen.
En condiciones normales, una vez transcurridos los primeros 90 días habrá
aproximadamente 90 copias diarias disponibles, sujeto a las cuotas de GitHub y
a que las ejecuciones finalicen correctamente. La sección `concurrency` evita
dos ejecuciones simultáneas; una nueva ejecución queda esperando en lugar de
cancelar la anterior.

## Verificación local del artifact

Después de descargar y descomprimir el artifact:

```bash
sha256sum red-contactos-db-YYYYMMDDTHHMMSSZ.sql.gpg
```

Comparar el resultado con `encrypted_sha256` del manifiesto. Luego descifrar
usando la passphrase conservada fuera de GitHub:

```bash
printf '%s' "$BACKUP_ENCRYPTION_KEY" | \
  gpg --batch \
    --pinentry-mode loopback \
    --passphrase-fd 0 \
    --decrypt red-contactos-db-YYYYMMDDTHHMMSSZ.sql.gpg \
    > backup.sql
```

Verificar el SQL original:

```bash
sha256sum backup.sql
wc -c backup.sql
```

Comparar con `plaintext_sha256` y `plaintext_size_bytes` del manifiesto.

## Restauración segura en una D1 temporal

No utilizar nunca `red-contactos-db` como destino de esta prueba.

1. Crear una base D1 temporal con otro nombre e ID.
2. Importar el archivo únicamente en esa base:

```bash
npx wrangler d1 execute red-contactos-restore-test \
  --remote \
  --file backup.sql
```

3. Validar integridad referencial:

```sql
PRAGMA foreign_key_check;
```

4. Validar tablas y cantidades:

```bash
npx wrangler d1 execute red-contactos-restore-test --remote \
  --command "SELECT 'records' AS table_name, COUNT(*) AS row_count FROM records UNION ALL SELECT 'relationships', COUNT(*) FROM relationships UNION ALL SELECT 'node_positions', COUNT(*) FROM node_positions UNION ALL SELECT 'admin_users', COUNT(*) FROM admin_users;"
```

5. Comparar también las tablas de autenticación, importaciones, índices y
   triggers con las migraciones del proyecto.

La documentación oficial de D1 contempla exportación e importación mediante
Wrangler. [D1 import/export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)

## Riesgos y límites

- GitHub Actions y artifacts dependen de la disponibilidad y cuotas de GitHub.
- La retención de 90 días depende del límite configurado para el repositorio.
- El almacenamiento consumido incluye SQL cifrado y manifiestos.
- Un usuario con permisos de escritura en el repositorio puede modificar el
  workflow y potencialmente acceder a secrets durante una ejecución; mantener
  el acceso de escritura restringido.
- Si se compromete `CLOUDFLARE_API_TOKEN`, debe revocarse inmediatamente y
  considerarse expuesta la base completa.
- Si se pierde `BACKUP_ENCRYPTION_KEY`, no será posible restaurar los artifacts.
- D1 exporta la base remota y puede tardar más que el timeout de 30 minutos en
  bases grandes; el job fallará sin subir un artifact incompleto.

## Referencias de seguridad

- [Workflow syntax y permisos](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)
- [Uso seguro de GitHub Actions](https://docs.github.com/en/actions/reference/security/secure-use)
- [Permisos API de Cloudflare](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)
