// SPDX-License-Identifier: GPL-3.0-or-later OR Apache-2.0
// ดัดแปลงจากตัวอย่างของ libadb-android (AdbConnectionManager.java)
package io.github.xarif09.droidweb.helper;

import android.content.Context;
import android.os.Build;
import android.sun.misc.BASE64Encoder;
import android.sun.security.provider.X509Factory;
import android.sun.security.x509.AlgorithmId;
import android.sun.security.x509.CertificateAlgorithmId;
import android.sun.security.x509.CertificateExtensions;
import android.sun.security.x509.CertificateIssuerName;
import android.sun.security.x509.CertificateSerialNumber;
import android.sun.security.x509.CertificateSubjectName;
import android.sun.security.x509.CertificateValidity;
import android.sun.security.x509.CertificateVersion;
import android.sun.security.x509.CertificateX509Key;
import android.sun.security.x509.KeyIdentifier;
import android.sun.security.x509.PrivateKeyUsageExtension;
import android.sun.security.x509.SubjectKeyIdentifierExtension;
import android.sun.security.x509.X500Name;
import android.sun.security.x509.X509CertImpl;
import android.sun.security.x509.X509CertInfo;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Date;
import java.util.Random;

import io.github.muntashirakon.adb.AbsAdbConnectionManager;

/** กุญแจ ADB ของแอปนี้ (สร้างครั้งแรกแล้วเก็บในพื้นที่ส่วนตัวของแอป) และการเชื่อมต่อกับ adbd ของเครื่องนี้เอง */
public class AdbManager extends AbsAdbConnectionManager {
    private static AdbManager instance;

    public static synchronized AdbManager get(@NonNull Context context) throws Exception {
        if (instance == null) instance = new AdbManager(context.getApplicationContext());
        return instance;
    }

    private PrivateKey privateKey;
    private Certificate certificate;

    private AdbManager(@NonNull Context context) throws Exception {
        setApi(Build.VERSION.SDK_INT);
        privateKey = readKey(context);
        certificate = readCert(context);
        if (privateKey == null || certificate == null) {
            KeyPairGenerator gen = KeyPairGenerator.getInstance("RSA");
            gen.initialize(2048, new SecureRandom());
            KeyPair pair = gen.generateKeyPair();
            PublicKey publicKey = pair.getPublic();
            privateKey = pair.getPrivate();

            String algorithm = "SHA512withRSA";
            Date notBefore = new Date();
            Date notAfter = new Date(System.currentTimeMillis() + 10L * 365 * 86400000L);
            CertificateExtensions ext = new CertificateExtensions();
            ext.set("SubjectKeyIdentifier", new SubjectKeyIdentifierExtension(new KeyIdentifier(publicKey).getIdentifier()));
            ext.set("PrivateKeyUsage", new PrivateKeyUsageExtension(notBefore, notAfter));
            X500Name name = new X500Name("CN=DroidWeb Helper");
            X509CertInfo info = new X509CertInfo();
            info.set("version", new CertificateVersion(2));
            info.set("serialNumber", new CertificateSerialNumber(new Random().nextInt() & Integer.MAX_VALUE));
            info.set("algorithmID", new CertificateAlgorithmId(AlgorithmId.get(algorithm)));
            info.set("subject", new CertificateSubjectName(name));
            info.set("key", new CertificateX509Key(publicKey));
            info.set("validity", new CertificateValidity(notBefore, notAfter));
            info.set("issuer", new CertificateIssuerName(name));
            info.set("extensions", ext);
            X509CertImpl cert = new X509CertImpl(info);
            cert.sign(privateKey, algorithm);
            certificate = cert;

            writeKey(context, privateKey);
            writeCert(context, certificate);
        }
    }

    @NonNull @Override protected PrivateKey getPrivateKey() { return privateKey; }
    @NonNull @Override protected Certificate getCertificate() { return certificate; }
    @NonNull @Override protected String getDeviceName() { return "DroidWeb Helper"; }

    @Nullable
    private static Certificate readCert(@NonNull Context context) {
        File f = new File(context.getFilesDir(), "cert.pem");
        if (!f.exists()) return null;
        try (InputStream in = new FileInputStream(f)) {
            return CertificateFactory.getInstance("X.509").generateCertificate(in);
        } catch (Exception e) { return null; }
    }

    private static void writeCert(@NonNull Context context, @NonNull Certificate cert) throws Exception {
        try (OutputStream os = new FileOutputStream(new File(context.getFilesDir(), "cert.pem"))) {
            os.write(X509Factory.BEGIN_CERT.getBytes(StandardCharsets.UTF_8));
            os.write('\n');
            new BASE64Encoder().encode(cert.getEncoded(), os);
            os.write('\n');
            os.write(X509Factory.END_CERT.getBytes(StandardCharsets.UTF_8));
        }
    }

    @Nullable
    private static PrivateKey readKey(@NonNull Context context) {
        File f = new File(context.getFilesDir(), "private.key");
        if (!f.exists()) return null;
        byte[] bytes = new byte[(int) f.length()];
        try (DataInputStream in = new DataInputStream(new FileInputStream(f))) {
            in.readFully(bytes);
            return KeyFactory.getInstance("RSA").generatePrivate(new PKCS8EncodedKeySpec(bytes));
        } catch (Exception e) { return null; }
    }

    private static void writeKey(@NonNull Context context, @NonNull PrivateKey key) throws IOException {
        try (OutputStream os = new FileOutputStream(new File(context.getFilesDir(), "private.key"))) {
            os.write(key.getEncoded());
        }
    }
}
