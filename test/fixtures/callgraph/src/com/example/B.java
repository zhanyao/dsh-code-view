package com.example;

/** Middle hop of the fixture chain. */
public class B {

  private final C c = new C();

  public String b() {
    return c.c();
  }
}
