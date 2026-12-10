import java.io.File;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.X509Certificate;
import java.security.interfaces.RSAPublicKey;
import java.util.Arrays;
import java.util.Base64;
import java.util.HexFormat;

class SignAndroidUpdateManifest {
  public static void main(String[] args) {
    char[] storePassword = null;
    char[] keyPassword = null;
    try {
      storePassword = required("MUSTER_ANDROID_KEYSTORE_PASSWORD").toCharArray();
      String configuredKeyPassword = System.getenv("MUSTER_ANDROID_KEY_PASSWORD");
      keyPassword = configuredKeyPassword == null ? storePassword.clone() : configuredKeyPassword.toCharArray();
      KeyStore store = KeyStore.getInstance(new File(required("MUSTER_ANDROID_KEYSTORE")), storePassword);
      String alias = System.getenv("MUSTER_ANDROID_KEY_ALIAS");
      if (alias == null || alias.isEmpty()) {
        var aliases = store.aliases();
        while (aliases.hasMoreElements()) {
          String candidate = aliases.nextElement();
          if (!store.entryInstanceOf(candidate, KeyStore.PrivateKeyEntry.class)) continue;
          if (alias != null && !alias.isEmpty()) throw new IllegalArgumentException("Select an explicit signing alias");
          alias = candidate;
        }
        if (alias == null || alias.isEmpty()) throw new IllegalArgumentException("APK signing key is missing");
      }
      X509Certificate cert = (X509Certificate) store.getCertificate(alias);
      if (cert == null || !(cert.getPublicKey() instanceof RSAPublicKey rsa) || rsa.getModulus().bitLength() < 2048 ||
          cert.getSubjectX500Principal().getName().matches("(?i)(.*,)?CN=Android Debug(,.*)?")) {
        throw new IllegalArgumentException("Permanent non-debug RSA certificate required");
      }
      String fingerprint = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(cert.getEncoded()));
      if (args.length != 1 || !MessageDigest.isEqual(fingerprint.getBytes(java.nio.charset.StandardCharsets.US_ASCII),
          args[0].getBytes(java.nio.charset.StandardCharsets.US_ASCII))) {
        throw new IllegalArgumentException("APK signer differs from release signer");
      }
      PrivateKey key = (PrivateKey) store.getKey(alias, keyPassword);
      byte[] message = System.in.readNBytes(16385);
      if (message.length == 0 || message.length > 16384) throw new IllegalArgumentException("Invalid manifest size");
      Signature signature = Signature.getInstance("SHA256withRSA");
      signature.initSign(key);
      signature.update(message);
      System.out.print(Base64.getUrlEncoder().withoutPadding().encodeToString(signature.sign()));
    } catch (Exception failure) {
      System.err.println("Unable to sign manifest with the same permanent RSA key that signed the APK.");
      System.exit(1);
    } finally {
      if (storePassword != null) Arrays.fill(storePassword, '\0');
      if (keyPassword != null) Arrays.fill(keyPassword, '\0');
    }
  }

  private static String required(String name) {
    String value = System.getenv(name);
    if (value == null || value.isEmpty()) throw new IllegalArgumentException("Missing signing configuration");
    return value;
  }
}
