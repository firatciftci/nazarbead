-keepattributes SourceFile,LineNumberTable

# Without this, R8 merges exception classes, and a crash can carry the name of an unrelated exception.
-keep,allowshrinking,allowobfuscation class * extends java.lang.Throwable
