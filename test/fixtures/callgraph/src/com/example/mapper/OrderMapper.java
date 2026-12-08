package com.example.mapper;

/** Mapper interface; the SQL lives in resources/OrderMapper.xml. */
public interface OrderMapper {

  Order selectById(long id);
}
