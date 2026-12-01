# 测试用证书

只给测试里的 HTTPS 假 NAS 用，不是真实凭据。

- `ca.pem`：测试用的私有 CA，私钥生成后已删除。
- `nas.pem`、`nas-key.pem`：这个 CA 签发的服务器证书和私钥，有效期 100 年。SAN 为 `IP:127.0.0.1`、`DNS:localhost`，以及 `tests/helpers/fakeNasNetwork.cjs` 把请求转到本机假 NAS 时用到的主机名：`nas.example`、`nas2.example`、`nas.example.com`、`demo.fnos.net`、`5ddd.com`。

重新生成时，用 `openssl` 新建一个 CA，签发同样 SAN 的服务器证书，然后删掉 CA 私钥。
