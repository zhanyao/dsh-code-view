package com.example;

/** Fixture entry point: A -> B -> C -> D. */
public class A {

  private final B b = new B();

  public String a() {
    return b.b();
  }
}
